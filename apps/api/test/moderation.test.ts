import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { activity, blockedAddresses, collections, collectionStatsDaily, media, offers, tokens, wallets } from "../src/db/schema";
import { refreshStats } from "../src/indexer/indexer";
import { walletFacts } from "../src/indexer/tzkt";
import { cidOf } from "../src/media/cid";
import { refreshSanctions } from "../src/moderation";
import { findWashTrades, learnWallets } from "../src/wash";
import { signIn, testApp } from "./helpers";
import { InMemorySigner } from "@taquito/signer";
import { b58Encode, PrefixV2 } from "@taquito/utils";

const addressOf = (n: number) => new InMemorySigner(b58Encode(new Uint8Array(32).fill(n), PrefixV2.Ed25519Seed)).publicKeyHash();

describe("moderation", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let admin: Awaited<ReturnType<typeof signIn>>;
  let user: Awaited<ReturnType<typeof signIn>>;
  let other: Awaited<ReturnType<typeof signIn>>;
  const slug = "glass-bodies";
  const call = (method: "GET" | "POST", url: string, who?: { cookies: Record<string, string> }, payload?: object) => t.app.inject({ method, url, cookies: who?.cookies, payload });

  before(async () => {
    t = await testApp({ env: { ADMIN_ADDRESSES: await addressOf(1) } });
    [admin, user, other] = [await signIn(t.app, 1), await signIn(t.app, 2), await signIn(t.app, 3)];
  });
  after(() => t.close());

  const listed = async () => (await call("GET", `/v1/collections/${slug}/items?status=listed&sort=low&limit=200`)).json().items as { id: number; price: number; listing: { seller: string } }[];
  const floor = async () => (await call("GET", `/v1/collections/${slug}`)).json().collection?.floor ?? (await call("GET", `/v1/collections/${slug}`)).json().floor;

  test("the admin pages are closed to others", async () => {
    for (const path of ["cases", "flags", "blocked", "log"]) {
      assert.equal((await call("GET", `/v1/admin/${path}`)).statusCode, 404);
      assert.equal((await call("GET", `/v1/admin/${path}`, user)).statusCode, 404);
      assert.equal((await call("GET", `/v1/admin/${path}`, admin)).statusCode, 200);
    }
    assert.equal((await call("POST", "/v1/admin/actions", user, { action: "ban", target: { address: other.address } })).statusCode, 404);
    assert.equal((await call("GET", "/v1/me", admin)).json().admin, true);
    assert.equal((await call("GET", "/v1/me", user)).json().admin, false);
  });

  test("a report is opened once, decided once, and everyone who reported hears of it", async () => {
    const [cheapest, second] = await listed();
    assert.equal(await floor(), cheapest.price);
    const target = { slug, tokenId: cheapest.id };
    assert.equal((await call("POST", "/v1/reports", undefined, { target, reason: "stolen" })).statusCode, 401);
    assert.equal((await call("POST", "/v1/reports", user, { target: { slug, tokenId: 999_999 }, reason: "stolen" })).statusCode, 404);
    assert.equal((await call("POST", "/v1/reports", user, { target, reason: "stolen", details: "I made this", links: ["javascript:alert(1)"] })).statusCode, 400);
    const { id } = (await call("POST", "/v1/reports", user, { target, reason: "stolen", details: "I made this", links: ["https://example.com/original"] })).json();
    assert.equal((await call("POST", "/v1/reports", user, { target, reason: "scam" })).statusCode, 409);
    await call("POST", "/v1/reports", other, { target, reason: "copyright" });
    const queue = (await call("GET", "/v1/admin/cases", admin)).json().cases;
    assert.deepEqual([queue.length, queue[0].others, queue[0].about.href], [2, 1, `/item/${slug}/${cheapest.id}`]);
    assert.match((await call("GET", "/v1/me/notifications", admin)).json().notifications[0].title, /^New report/);

    assert.equal((await call("POST", `/v1/admin/cases/${id}`, admin, { decision: "upheld", actions: ["hide"], note: "Copy of another work" })).json().closed, 2);
    assert.equal((await call("POST", `/v1/admin/cases/${id}`, admin, { decision: "rejected" })).statusCode, 404);
    assert.equal((await call("GET", `/v1/items/${slug}/${cheapest.id}`)).statusCode, 404);
    assert.equal((await listed())[0].id, second.id);
    assert.equal(await floor(), second.price);
    assert.ok(!JSON.stringify((await call("GET", `/v1/activity?collection=${slug}&limit=100`)).json()).includes(`"itemId":${cheapest.id},`));
    for (const who of [user, other]) assert.equal((await call("GET", "/v1/me/notifications", who)).json().notifications[0].title, "We acted on your report");

    await call("POST", "/v1/admin/actions", admin, { action: "delist", target });
    const item = (await call("GET", `/v1/items/${slug}/${cheapest.id}`)).json();
    assert.deepEqual([item.item.price, item.listings.length, item.offers.filter((o: { kind: string }) => o.kind === "item").length], [null, 0, 0]);
    await call("POST", "/v1/admin/actions", admin, { action: "restore", target });
    assert.equal(await floor(), cheapest.price);
    const log = (await call("GET", "/v1/admin/log", admin)).json().log;
    assert.deepEqual(log.map((l: { action: string }) => l.action), ["restore", "delist", "hide"]);
  });

  test("a hidden collection is gone everywhere", async () => {
    await call("POST", "/v1/admin/actions", admin, { action: "hide", target: { slug } });
    assert.equal((await call("GET", `/v1/collections/${slug}`)).statusCode, 404);
    for (const url of ["/v1/collections", "/v1/search?q=glass", "/v1/highlights?per=3"]) assert.ok(!(await call("GET", url)).body.includes(`"${slug}"`), url);
    await call("POST", "/v1/admin/actions", admin, { action: "restore", target: { slug } });
    assert.equal((await call("GET", `/v1/collections/${slug}`)).statusCode, 200);
  });

  test("badges come only from a review, and only creators can ask", async () => {
    const [c] = await t.database.db.select().from(collections).where(eq(collections.slug, slug));
    const details = "We are the studio behind this collection.";
    assert.equal((await call("POST", "/v1/me/verification", user, { slug, details })).statusCode, 403);
    await t.database.db.update(collections).set({ creatorAddr: user.address, verified: false }).where(eq(collections.slug, slug));
    const a = (await call("POST", "/v1/me/verification", user, { slug, details })).json();
    const b = (await call("POST", "/v1/me/verification", user, { details, links: ["https://example.com"] })).json();
    await call("POST", `/v1/admin/cases/${a.id}`, admin, { decision: "rejected", note: "Please add a link to your site." });
    await call("POST", `/v1/admin/cases/${b.id}`, admin, { decision: "upheld" });
    const [after] = await t.database.db.select().from(collections).where(eq(collections.slug, slug));
    assert.equal(after.verified, false);
    assert.equal((await call("GET", `/v1/profiles/${user.address}`)).json().profile.verified, true);
    assert.deepEqual((await call("GET", "/v1/me/cases", user)).json().cases.slice(0, 2).map((x: { status: string; note: string | null }) => [x.status, x.note]), [["upheld", null], ["rejected", "Please add a link to your site."]]);
    // Saving the profile does not touch the badge.
    await t.app.inject({ method: "PUT", url: "/v1/me/profile", cookies: user.cookies, payload: { displayName: "Studio" } });
    assert.equal((await call("GET", `/v1/profiles/${user.address}`)).json().profile.verified, true);
    await t.database.db.update(collections).set({ creatorAddr: c.creatorAddr, verified: c.verified }).where(eq(collections.slug, slug));
  });

  test("a banned address loses its session, listings and offers, until it is unbanned", async () => {
    const before = await listed();
    const { seller } = before[0].listing;
    const ban = (address: string, action = "ban") => call("POST", "/v1/admin/actions", admin, { action, target: { address }, note: "Sells copies" });
    await ban(seller);
    assert.ok((await listed()).every((i) => i.listing.seller !== seller));
    await t.database.db.insert(offers).values({ marketplace: "demo", id: 999_001, kind: "collection", contract: (await t.database.db.select().from(collections).where(eq(collections.slug, slug)))[0].contract, bidder: other.address, priceMutez: 9e12 });
    const top = async () => (await call("GET", `/v1/items/${slug}/${before[0].id}`)).json().offers[0]?.bidder;
    assert.equal(await top(), other.address);
    await ban(other.address);
    assert.notEqual(await top(), other.address);
    assert.equal((await call("GET", "/v1/me", other)).statusCode, 401);
    await assert.rejects(signIn(t.app, 3), /may not use/);
    assert.equal((await call("GET", `/v1/accounts/${other.address}/screen`)).json().blocked, true);
    assert.equal((await ban(admin.address)).statusCode, 422);
    for (const a of [seller, other.address]) await ban(a, "unban");
    assert.equal((await listed()).length, before.length);
    other = await signIn(t.app, 3);
  });

  test("a blocked file is not served or accepted again", async () => {
    const cid = cidOf(Buffer.from("a stolen picture"));
    await t.database.db.insert(media).values({ cid, kind: "image", mime: "image/png", bytes: 1, uploader: user.address });
    const [c] = await t.database.db.select().from(collections).where(eq(collections.slug, slug));
    const item = { slug, tokenId: (await listed())[0].id };
    assert.equal((await call("POST", "/v1/admin/actions", admin, { action: "block_file", target: item })).json().error, "This item's file was not uploaded here, so there is nothing to block. Hide the item instead.");
    await t.database.db.update(tokens).set({ artifactUri: `ipfs://${cid}` }).where(and(eq(tokens.contract, c.contract), eq(tokens.tokenId, item.tokenId)));
    assert.equal((await call("POST", "/v1/admin/actions", admin, { action: "block_file", target: item })).statusCode, 200);
    assert.equal((await call("GET", `/v1/media/${cid}`)).statusCode, 451);
  });

  test("sanctions lists block addresses, and a broken list changes nothing", async () => {
    const db = t.database.db;
    const list = async () => `"SMITH, John", Digital Currency Address - XTZ ${user.address}; alt. Digital Currency Address - XBT 12QtD5BFwRsdNsAZY76UVE1xyCGNTojH9h;`;
    assert.equal(await refreshSanctions(db, ["https://list.example/a.csv"], list), 1);
    assert.equal((await call("GET", "/v1/me", user)).statusCode, 401);
    assert.equal((await call("POST", "/v1/admin/actions", admin, { action: "unban", target: { address: user.address } })).statusCode, 422);
    await assert.rejects(refreshSanctions(db, ["https://list.example/a.csv"], async () => "<html>maintenance</html>"), /keeping/);
    assert.equal((await db.select().from(blockedAddresses)).length, 1);
    assert.equal(await refreshSanctions(db, ["https://list.example/a.csv"], async () => `XTZ ${other.address}`), 1);
    assert.deepEqual((await db.select().from(blockedAddresses)).map((b) => b.address), [other.address]);
    await db.delete(blockedAddresses);
  });
});

describe("wash trading", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  let contract: string;
  let admin: Awaited<ReturnType<typeof signIn>>;
  const slug = "glass-bodies";
  const who = (c: string) => `tz1${c.repeat(33)}`;
  const day = (n: number) => new Date(Date.now() - n * 86_400_000);
  let n = 0;
  const sale = async (from: string, to: string, tokenId: number, ago: number, price = 1_000_000) =>
    (await t.database.db.insert(activity).values({ opHash: `op${++n}`, ts: day(ago), kind: "sale", contract, tokenId, fromAddr: who(from), toAddr: who(to), priceMutez: price }).returning({ id: activity.id }))[0].id;
  const flags = async () => new Map((await t.database.db.select().from(activity).where(eq(activity.contract, contract))).map((a) => [a.id, a.excluded ? a.flag : a.flag && `(${a.flag})`]));

  before(async () => {
    t = await testApp({ env: { ADMIN_ADDRESSES: await addressOf(1) } });
    admin = await signIn(t.app, 1);
    const { db } = t.database;
    [{ contract }] = await db.update(collections).set({ indexed: true }).where(eq(collections.slug, slug)).returning();
    await db.delete(activity).where(eq(activity.contract, contract));
  });
  after(() => t.close());

  test("finds staged sales, and leaves ordinary ones alone", async () => {
    const { db } = t.database;
    const back = [await sale("A", "B", 1, 5), await sale("B", "A", 1, 4)];
    const ring = [await sale("C", "D", 2, 9), await sale("D", "E", 2, 8), await sale("E", "C", 2, 7)];
    const pair = [await sale("F", "G", 3, 9), await sale("G", "F", 4, 8), await sale("F", "G", 5, 7), await sale("G", "F", 6, 6)];
    const funded = await sale("H", "J", 7, 3);
    const exchange = await sale("K", "L", 8, 3);
    await db.insert(wallets).values([
      { address: who("H"), funder: who("Z") }, { address: who("J"), funder: who("Z") },
      { address: who("K"), funder: who("X"), funderShared: true }, { address: who("L"), funder: who("X"), funderShared: true },
    ]);
    await db.update(collectionStatsDaily).set({ floorMutez: 1_000_000 }).where(eq(collectionStatsDaily.slug, slug));
    const high = await sale("M", "N", 9, 3, 50_000_000);
    const plain = [await sale("P", "Q", 10, 3), await sale("Q", "R", 10, 2), await sale("P", "Q", 11, 2)];
    const late = [await sale("S", "T", 12, 50), await sale("T", "S", 12, 5)]; // bought back after 45 days
    assert.equal(await findWashTrades(db), 2 + 3 + 4 + 1 + 1);
    const f = await flags();
    for (const id of [...back, ...ring]) assert.equal(f.get(id), "round_trip");
    for (const id of pair) assert.equal(f.get(id), "same_wallets");
    assert.equal(f.get(funded), "same_funder");
    assert.equal(f.get(high), "(far_above_floor)");
    for (const id of [exchange, ...plain, ...late]) assert.equal(f.get(id), null);
    assert.equal(await findWashTrades(db), 0);
  });

  test("flagged sales are not volume, until an admin clears them", async () => {
    const { db } = t.database;
    const on = async (ago: number) => (await db.select().from(collectionStatsDaily).where(and(eq(collectionStatsDaily.slug, slug), eq(collectionStatsDaily.day, day(ago).toISOString().slice(0, 10)))))[0];
    assert.equal((await on(4)).sales, 0); // only B → A
    await refreshStats(db);
    const total = async () => (await t.app.inject(`/v1/collections/${slug}`)).body.match(/"volTotal":([\d.]+)/)![1];
    // exchange 1, high 50, plain 3, late 2
    assert.equal(+(await total()), 56);
    const rows = (await t.app.inject({ url: "/v1/admin/flags", cookies: admin.cookies })).json().flags;
    assert.equal(rows.length, 11);
    const back = rows.find((r: { tokenId: number; from: string }) => r.tokenId === 1 && r.from === who("B"));
    await t.app.inject({ method: "POST", url: `/v1/admin/flags/${back.id}`, cookies: admin.cookies, payload: { excluded: false } });
    assert.equal((await on(4)).sales, 1);
    assert.equal(await findWashTrades(db), 0); // the decision stands
    const r = (await t.app.inject(`/v1/accounts/${who("A")}/reputation`)).json();
    assert.deepEqual([r.sold, r.bought, r.excludedSales, r.partners, r.blocked], [0, 1, 1, 1, false]);
    const marked = (await t.app.inject(`/v1/activity?collection=${slug}&kind=sale&limit=100`)).json().activity.filter((a: { excluded?: boolean }) => a.excluded);
    assert.equal(marked.length, 9);
  });

  test("wallets are looked up once", async () => {
    const server = createServer((req, res) => {
      const url = new URL(req.url!, "http://x");
      res.setHeader("content-type", "application/json");
      if (url.pathname.startsWith("/v1/operations")) return res.end(JSON.stringify([{ address: who("X") }]));
      res.end(JSON.stringify(url.pathname.endsWith(who("X")) ? { type: "user", numTransactions: 90_000 } : { type: "user", firstActivityTime: "2021-01-01T00:00:00Z" }));
    }).listen(0);
    const url = `http://localhost:${(server.address() as AddressInfo).port}`;
    assert.deepEqual(await walletFacts(url, who("A")), { firstSeen: "2021-01-01T00:00:00Z", funder: who("X"), funderShared: true });
    const asked = await learnWallets(t.database.db, url, 100);
    assert.ok(asked >= 10);
    assert.equal(await learnWallets(t.database.db, url, 100), 0);
    assert.equal((await t.app.inject(`/v1/accounts/${who("A")}/reputation`)).json().firstSeen, "2021-01-01T00:00:00.000Z");
    server.close();
  });
});
