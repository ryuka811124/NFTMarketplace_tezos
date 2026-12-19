import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { allowlist, blockedAddresses, collections, documents, holdings, kycChecks, rentDistributions, rentShares } from "../src/db/schema";
import { runJobs } from "../src/jobs";
import { personaDecision, personaSigned, registryJob, remindInvestors } from "../src/kyc";
import { holdersAt, splitRent } from "../src/property";
import { workingRpc } from "../src/rpc";
import { signIn, testApp } from "./helpers";

const REGISTRY = "KT1FKjCGGohWucDVX9A2nK5sVfjD8jogNZfj";
const PDF = Buffer.from("%PDF-1.7\nThe appraisal of a property.\n");

describe("rent", () => {
  test("a split always adds up, whatever the numbers", () => {
    const shares = splitRent([{ holder: "c", units: 1 }, { holder: "a", units: 1 }, { holder: "b", units: 1 }], 100);
    assert.deepEqual(shares.map((s) => s.mutez), [33, 34, 33]); // equal remainders: by address
    for (let seed = 1; seed < 400; seed++) {
      const holders = Array.from({ length: 1 + (seed % 37) }, (_, i) => ({ holder: `h${i}`, units: 1 + ((seed * 7919 * (i + 1)) % 1_000_003) }));
      const total = 1 + ((seed * 104_729) % 9_999_991);
      const out = splitRent(holders, total);
      assert.equal(out.reduce((a, s) => a + s.mutez, 0), total);
      const units = holders.reduce((a, h) => a + h.units, 0);
      for (const s of out) assert.ok(Math.abs(s.mutez - (total * s.units) / units) < 1);
    }
    // Products larger than a JavaScript number can hold exactly.
    const big = splitRent([{ holder: "a", units: 999_999_999_999 }, { holder: "b", units: 1 }], 9_000_000_000_000);
    assert.equal(big.reduce((a, s) => a + s.mutez, 0), 9_000_000_000_000);
    assert.deepEqual(splitRent([], 5), []);
  });

  test("reads every page of a snapshot", async () => {
    const all = Array.from({ length: 2_345 }, (_, i) => ({ account: { address: `tz${i}` }, balance: String(i % 5) }));
    const seen: string[] = [];
    const server = createServer((req, res) => {
      const u = new URL(req.url!, "http://x");
      seen.push(u.pathname);
      const at = Number(u.searchParams.get("offset"));
      res.end(JSON.stringify(all.slice(at, at + Number(u.searchParams.get("limit")))));
    }).listen(0);
    const held = await holdersAt(`http://localhost:${(server.address() as AddressInfo).port}`, "KT1x", 0, 123);
    server.close();
    assert.equal(held.length, all.filter((a) => a.balance !== "0").length);
    assert.deepEqual(seen, Array(3).fill("/v1/tokens/historical_balances/123"));
  });
});

test("the first node that is up to date is used", async () => {
  const node = (age: number) => createServer((_req, res) => res.end(JSON.stringify({ timestamp: new Date(Date.now() - age).toISOString() }))).listen(0);
  const [old, fresh] = [node(3_600_000), node(5_000)];
  const url = (s: typeof old) => `http://localhost:${(s.address() as AddressInfo).port}`;
  assert.equal(await workingRpc({ TEZOS_RPC_URLS: ["http://localhost:1", url(old), url(fresh)] }), url(fresh));
  await assert.rejects(workingRpc({ TEZOS_RPC_URLS: [url(old)] }), /last block is old/);
  old.close();
  fresh.close();
});

describe("investors", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let admin: Awaited<ReturnType<typeof signIn>>;
  let user: Awaited<ReturnType<typeof signIn>>;
  const SECRET = "wbhsec_test";
  const hook = (body: object, secret = SECRET, at = Date.now()) => {
    const raw = JSON.stringify(body);
    const ts = Math.floor(at / 1000);
    return t.app.inject({ method: "POST", url: "/v1/kyc/persona", headers: { "content-type": "application/json", "persona-signature": `t=${ts},v1=${createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex")}` }, payload: raw });
  };
  const event = (name: string, reference: string, at = new Date()) => ({ data: { type: "event", id: "evt_1", attributes: { name, "created-at": at.toISOString(), payload: { data: { type: "inquiry", id: reference, attributes: { status: "approved", "reference-id": null } } } } } });

  before(async () => {
    const boot = await testApp({ seed: false });
    const a = (await signIn(boot.app, 1)).address;
    await boot.close();
    t = await testApp({ seed: false, env: { ADMIN_ADDRESSES: a, REGISTRY_CONTRACT: REGISTRY, PERSONA_API_KEY: "k", PERSONA_TEMPLATE_ID: "itmpl_x", PERSONA_WEBHOOK_SECRET: SECRET, KYC_OPERATOR_KEY: "edsk-test" } });
    [admin, user] = [await signIn(t.app, 1), await signIn(t.app, 2)];
  });
  after(() => t.close());

  test("only Persona's own messages count", () => {
    const body = Buffer.from("{}");
    const now = Date.now();
    const sig = (secret: string, ts: number) => `t=${ts},v1=${createHmac("sha256", secret).update(`${ts}.{}`).digest("hex")}`;
    const ts = Math.floor(now / 1000);
    assert.equal(personaSigned(SECRET, sig(SECRET, ts), body, now), true);
    assert.equal(personaSigned(SECRET, `${sig("the old one", ts)} ${sig(SECRET, ts)}`, body, now), true);
    for (const bad of ["", "t=1", sig("another", ts), sig(SECRET, ts - 3_600)]) assert.equal(personaSigned(SECRET, bad, body, now), false);
    assert.equal(personaDecision(event("inquiry.started", "inq_1")), null);
    assert.equal(personaDecision({}), null);
  });

  test("an approval is written to the registry once, and a later refusal takes it back", async () => {
    const { db } = t.database;
    await db.insert(kycChecks).values({ address: user.address, provider: "persona", reference: "inq_1" });
    assert.equal((await hook(event("inquiry.approved", "inq_1"), "wrong")).statusCode, 401);
    const at = new Date(Date.now() - 60_000);
    assert.equal((await hook(event("inquiry.approved", "inq_1", at))).statusCode, 200);
    await hook(event("inquiry.approved", "inq_1", at)); // sent twice
    await hook(event("inquiry.declined", "inq_1", new Date(at.getTime() - 5_000))); // older, late
    const sent: { address: string; tier: number; expiry: string | null }[][] = [];
    const handlers = { registry: registryJob(db, t.config, async (batch) => (sent.push(batch), "opKYC")) };
    await runJobs(db, handlers);
    await runJobs(db, handlers);
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].length, sent[0][0].address, sent[0][0].tier], [1, user.address, 1]);
    assert.ok(Date.parse(sent[0][0].expiry!) > Date.now() + 364 * 86_400_000);
    const me = (await t.app.inject({ url: "/v1/me/kyc", cookies: user.cookies })).json();
    assert.deepEqual([me.provider, me.check.status, me.check.registered, me.investor.verified], ["persona", "approved", true, false]);

    // The indexer copies the chain's answer.
    await db.insert(allowlist).values({ address: user.address, tier: 1, expiresAt: new Date(Date.now() + 10 * 86_400_000) });
    assert.equal((await t.app.inject(`/v1/accounts/${user.address}/investor`)).json().verified, true);
    assert.equal(await remindInvestors(db), 1);
    assert.equal(await remindInvestors(db), 0);

    await hook(event("inquiry.declined", "inq_1"));
    await runJobs(db, handlers);
    assert.deepEqual(sent[1], [{ address: user.address, tier: 0, expiry: null }]);
  });

  test("a blocked address is never approved", async () => {
    const { db } = t.database;
    await db.insert(blockedAddresses).values({ address: user.address, source: "admin" });
    await db.insert(kycChecks).values({ address: user.address, provider: "persona", reference: "inq_2" });
    await hook(event("inquiry.approved", "inq_2"));
    const [row] = await db.select().from(kycChecks).where(eq(kycChecks.reference, "inq_2"));
    assert.equal(row.status, "rejected");
    const res = await t.app.inject({ method: "POST", url: `/v1/admin/investors/${row.id}`, cookies: admin.cookies, payload: { approved: true, note: "Saw the passport" } });
    assert.equal(res.statusCode, 422);
  });
});

describe("properties", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let admin: Awaited<ReturnType<typeof signIn>>;
  let issuer: Awaited<ReturnType<typeof signIn>>;
  let holder: Awaited<ReturnType<typeof signIn>>;
  let visitor: Awaited<ReturnType<typeof signIn>>;
  const slug = "azure-cove";
  let contract: string;
  type Who = { cookies: Record<string, string> } | null;
  const call = (method: "GET" | "POST" | "DELETE", url: string, who: Who = null, payload?: object) => t.app.inject({ method, url, cookies: who?.cookies, payload });
  const upload = (who: Who, query: string, body = PDF) => t.app.inject({ method: "POST", url: `/v1/collections/${slug}/documents?${query}`, cookies: who?.cookies, headers: { "content-type": "application/octet-stream" }, payload: body });

  before(async () => {
    const boot = await testApp({ seed: false });
    const a = (await signIn(boot.app, 1)).address;
    await boot.close();
    t = await testApp({ env: { ADMIN_ADDRESSES: a, REGISTRY_CONTRACT: REGISTRY } });
    [admin, issuer, holder, visitor] = await Promise.all([1, 2, 3, 4].map((n) => signIn(t.app, n)));
    [{ contract }] = await t.database.db.update(collections).set({ creatorAddr: issuer.address }).where(eq(collections.slug, slug)).returning();
    await t.database.db.insert(holdings).values({ contract, tokenId: 1, owner: holder.address, amount: 5 }).onConflictDoNothing();
  });
  after(() => t.close());

  test("figures come from reports, rent and sales", async () => {
    const f = (await call("GET", `/v1/collections/${slug}/property`)).json();
    assert.equal(f.appraisals.length, 4);
    assert.equal(f.rent.length, 4);
    assert.ok(Date.parse(f.rent[0].at) > Date.parse(f.rent[3].at));
    assert.ok(f.yieldPct > 5 && f.yieldPct < 12, String(f.yieldPct)); // the demo aims at 8.2%
    assert.ok(f.implied.length > 0 && f.implied.every((i: { usd: number }) => i.usd > 0));
    assert.equal((await call("GET", "/v1/collections/glass-bodies/property")).statusCode, 404);

    const post = (who: Who, b: object) => call("POST", `/v1/collections/${slug}/updates`, who, b);
    assert.equal((await post(visitor, { day: "2026-12-01", valuationUsd: 1, source: "Me" })).statusCode, 403);
    assert.equal((await post(issuer, { day: "2026-12-01", source: "Nothing new" })).statusCode, 400);
    const { id } = (await post(issuer, { day: "2026-12-19", valuationUsd: 31_000_000, occupancyPct: 91, source: "Apex Appraisals" })).json();
    const g = (await call("GET", `/v1/collections/${slug}/property`)).json();
    assert.deepEqual(g.valuation, { usd: 31_000_000, day: "2026-12-19", source: "Apex Appraisals" });
    await call("DELETE", `/v1/collections/${slug}/updates/${id}`, issuer);
    assert.notEqual((await call("GET", `/v1/collections/${slug}/property`)).json().valuation.usd, 31_000_000);
  });

  test("documents are encrypted, opened by the right people, and every opening is recorded", async () => {
    assert.equal((await upload(visitor, "title=Appraisal&kind=appraisal&access=public")).statusCode, 403);
    assert.equal((await upload(issuer, "title=Page&kind=other&access=public", Buffer.from("<html><script>"))).statusCode, 415);
    const ids: Record<string, number> = {};
    for (const access of ["public", "verified", "holders"]) {
      const res = (await upload(issuer, `title=Appraisal%20%C3%A92026&kind=appraisal&access=${access}`)).json();
      ids[access] = res.id;
      assert.equal(res.sha256, createHash("sha256").update(PDF).digest("hex"));
    }
    const [row] = await t.database.db.select().from(documents).where(eq(documents.id, ids.holders));
    assert.ok(!(await t.blobs.get(row.blob))!.includes("appraisal"), "stored in the clear");

    const link = (id: number, who: Who) => call("POST", `/v1/documents/${id}/link`, who);
    const codes = async (id: number) => Promise.all([null, visitor, holder, issuer, admin].map(async (w) => (await link(id, w)).statusCode));
    assert.deepEqual(await codes(ids.public), [200, 200, 200, 200, 200]);
    assert.deepEqual(await codes(ids.verified), [403, 403, 403, 200, 200]);
    assert.deepEqual(await codes(ids.holders), [403, 403, 200, 200, 200]);
    await t.database.db.insert(allowlist).values({ address: visitor.address, tier: 1 });
    assert.equal((await link(ids.verified, visitor)).statusCode, 200);

    const { path } = (await link(ids.holders, holder)).json();
    const file = await call("GET", path);
    assert.ok(file.rawPayload.equals(PDF));
    assert.equal(file.headers["cache-control"], "private, no-store");
    assert.match(String(file.headers["content-disposition"]), /^attachment; filename\*=UTF-8''Appraisal%20%C3%A92026\.pdf$/);
    for (const bad of [path.replace(`/${ids.holders}/`, `/${ids.verified}/`), path.replace(holder.address, visitor.address), path.replace(/until=\d+/, "until=9999999999"), path.replace(/until=\d+/, "until=1")]) {
      assert.equal((await call("GET", bad)).statusCode, 403);
    }
    const reads = (await call("GET", `/v1/collections/${slug}/documents/${ids.holders}/reads`, issuer)).json().reads;
    assert.deepEqual(reads.map((r: { address: string }) => r.address), [holder.address]);
    assert.equal((await call("GET", `/v1/collections/${slug}/documents/${ids.holders}/reads`, holder)).statusCode, 403);

    await call("DELETE", `/v1/collections/${slug}/documents/${ids.holders}`, issuer);
    assert.equal((await call("GET", path)).statusCode, 404);
    assert.equal(await t.blobs.get(row.blob), null);
    const list = (await call("GET", `/v1/collections/${slug}/documents`)).json().documents;
    assert.deepEqual(list.map((d: { access: string; open: boolean }) => [d.access, d.open]), [["verified", false], ["public", true]]);
  });

  test("our team decides when there is no identity service", async () => {
    const start = async () => (await call("POST", "/v1/me/kyc", holder)).json();
    assert.deepEqual(await start(), { url: null });
    assert.deepEqual(await start(), { url: null });
    const { checks, provider, automatic } = (await call("GET", "/v1/admin/investors", admin)).json();
    assert.deepEqual([checks.length, provider, automatic], [1, "manual", false]);
    assert.equal((await call("POST", `/v1/admin/investors/${checks[0].id}`, admin, { approved: true })).statusCode, 400);
    assert.equal((await call("POST", `/v1/admin/investors/${checks[0].id}`, admin, { approved: true, tier: 2, note: "Checked by our lawyer" })).statusCode, 200);
    assert.deepEqual((await call("GET", "/v1/me/kyc", holder)).json().check.status, "approved");
  });

  test("an issuer applies, and hears back", async () => {
    const property = { name: "Harbour Lofts", address: "Porto, Portugal", spv: "Harbour Lofts SPV LLC", valuationUsd: 4_200_000, units: 420_000, yieldPct: 6.1 };
    assert.equal((await call("POST", "/v1/me/applications", visitor, { ...property, units: 0 })).statusCode, 400);
    const { id } = (await call("POST", "/v1/me/applications", visitor, property)).json();
    assert.equal((await call("POST", "/v1/me/applications", visitor, property)).statusCode, 409);
    const [open] = (await call("GET", "/v1/admin/cases?kind=issuer", admin)).json().cases;
    assert.deepEqual([open.about.name, open.data.valuationUsd], ["Harbour Lofts", 4_200_000]);
    await call("POST", `/v1/admin/cases/${id}`, admin, { decision: "upheld", note: "Please send the title report." });
    const [n] = (await call("GET", "/v1/me/notifications", visitor)).json().notifications;
    assert.deepEqual([n.title, n.body], ["Harbour Lofts: we want to go on with your property", "Please send the title report."]);
  });

  test("an admin adds a collection that is on the chain", async () => {
    const c = { contract: "KT1CGhwMaUb8iwL4v68F1m3BM8gBrB3aqom1", slug: "harbour-lofts", name: "Harbour Lofts", category: "estate", creator: "Harbour", creatorAddr: issuer.address };
    const estate = { location: "Porto, Portugal", at: { lat: 41.15, lng: -8.61 }, type: "Residential", valuationUsd: 4.2e6, targetYield: 6.1, minInvestUsd: 100, unitPriceUsd: 10, totalUnits: 420_000, spv: "Harbour Lofts SPV LLC", distributions: "Quarterly", occupancy: 95 };
    assert.equal((await call("POST", "/v1/admin/collections", admin, c)).statusCode, 400);
    assert.equal((await call("POST", "/v1/admin/collections", admin, { ...c, contract: "KT1CGhwMaUb8iwL4v68F1m3BM8gBrB3aqom2", estate })).statusCode, 400);
    assert.equal((await call("POST", "/v1/admin/collections", admin, { ...c, estate })).statusCode, 201);
    assert.equal((await call("POST", "/v1/admin/collections", admin, { ...c, estate })).statusCode, 409);
    const shown = (await call("GET", "/v1/collections/harbour-lofts")).json().collection;
    assert.deepEqual([shown.onChain, shown.estate.at.lat], [true, 41.15]);
  });

  test("holders see the rent they can collect", async () => {
    const { db } = t.database;
    const dist = (id: number, status: "open" | "final") => ({ rentContract: "KT1rent", id, contract, tokenId: 1, period: `Q${id} 2026`, snapshotLevel: 1, totalMutez: 10_000_000, status, deadline: new Date(Date.now() + 1e10), openedAt: new Date() });
    await db.insert(rentDistributions).values([dist(1, "final"), dist(2, "open")]);
    await db.insert(rentShares).values([1, 2].map((distributionId) => ({ rentContract: "KT1rent", distributionId, holder: holder.address, amountMutez: 2_500_000 })));
    const { rent } = (await call("GET", `/v1/accounts/${holder.address}/rent`)).json();
    assert.deepEqual(rent.map((r: { id: number; amount: number; claimedAt: string | null }) => [r.id, r.amount, r.claimedAt]), [[1, 2.5, null]]);
    const [d] = (await call("GET", "/v1/admin/rent", admin)).json().distributions.filter((x: { id: number }) => x.id === 2);
    assert.deepEqual([d.total, d.allocated, d.status], [10, 2.5, "open"]);
  });
});
