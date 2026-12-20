import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";
import { verifySignature } from "@taquito/utils";
import { eq } from "drizzle-orm";
import { blockedAddresses, dropPermits, drops, wallets } from "../src/db/schema";
import { dropOldPermits, newPuzzle, openGuard, permitBytes, PUZZLE, solved } from "../src/permits";
import { signIn, testApp } from "./helpers";

// A key anyone can compute: 32 bytes of 9.
const GUARD = "edsk2jt5F9m2VWDtmDsdnC3p7y7doBwyZT38fuCm7bjrdAZWVXy5hK";
const DROPS = "KT1M5QFtNV3cvgkxgEdiG5xe29Ef4HgU4KdK";
const t = await testApp({ env: { DROP_GUARD_KEY: GUARD } });
after(() => t.close());
const db = t.database.db;
const guard = (await openGuard(t.config))!;
const [drop] = await db.select().from(drops).limit(1);
await db.update(drops).set({ guard: guard.publicKey, dropsContract: DROPS, dropId: 4, contract: DROPS, tokenId: 1 }).where(eq(drops.slug, drop.slug));

const solve = (puzzle: string) =>
  Array.from({ length: PUZZLE.count }, (_, i) => {
    for (let a = 0; ; a++) if (createHash("sha256").update(`${puzzle}:${i}:${a}`).digest().readUInt32BE(0) >>> (32 - PUZZLE.bits) === 0) return a;
  });
type User = Awaited<ReturnType<typeof signIn>>;
const post = (who: User, path: string, payload?: object, ip = "203.0.113.1") =>
  t.app.inject({ method: "POST", url: `/v1/drops/${drop.slug}/${path}`, cookies: who.cookies, payload: payload ?? {}, remoteAddress: ip });
async function ask(who: User, ip?: string) {
  const { puzzle } = (await post(who, "puzzle", undefined, ip)).json();
  return post(who, "permit", { puzzle, answers: solve(puzzle) }, ip);
}

test("the site tells which drops are guarded, and by which key", async () => {
  const list = (await t.app.inject("/v1/drops")).json().drops as { slug: string; sale?: { guarded: boolean } }[];
  assert.equal(list.find((d) => d.slug === drop.slug)!.sale!.guarded, true);
  assert.equal((await t.app.inject("/v1/config")).json().dropGuard, guard.publicKey);
});

test("a solved puzzle gives a permit for this wallet, drop and contract", async () => {
  const ana = await signIn(t.app, 11);
  const res = await ask(ana);
  assert.equal(res.statusCode, 200, res.body);
  const { expiry, signature } = res.json();
  const left = Date.parse(expiry) - Date.now();
  assert.ok(left > 28 * 60_000 && left <= 30 * 60_000);
  const bytes = (change = {}) => permitBytes({ contract: DROPS, chainId: "NetXsqzbfFenSTS", dropId: 4, buyer: ana.address, expiry: new Date(expiry), ...change });
  assert.ok(verifySignature(bytes(), guard.publicKey, signature));
  assert.ok(!verifySignature(bytes({ dropId: 5 }), guard.publicKey, signature));
  assert.equal((await ask(ana)).statusCode, 200, "asking again is fine");
  assert.equal((await db.select().from(dropPermits).where(eq(dropPermits.address, ana.address))).length, 1);
});

test("no permit without signing in, solving the puzzle, or for somebody else's puzzle", async () => {
  const [ben, cem] = [await signIn(t.app, 12), await signIn(t.app, 13)];
  assert.equal((await t.app.inject({ method: "POST", url: `/v1/drops/${drop.slug}/puzzle` })).statusCode, 401);
  const { puzzle } = (await post(ben, "puzzle")).json();
  const answers = solve(puzzle);
  assert.equal((await post(ben, "permit", { puzzle, answers: answers.map((a) => a + 1) })).statusCode, 403);
  assert.equal((await post(ben, "permit", { puzzle, answers: [1] })).statusCode, 400);
  assert.equal((await post(cem, "permit", { puzzle, answers })).statusCode, 403);
  const old = newPuzzle(t.secrets, drop.slug, ben.address, Date.now() - 11 * 60_000).puzzle;
  assert.equal(solved(t.secrets, drop.slug, ben.address, old, solve(old)), false, "puzzles run out");
  assert.equal((await post(ben, "permit", { puzzle, answers })).statusCode, 200);
});

test("at most five wallets from one place, or paid for by one wallet, and none that is blocked", async () => {
  const users = [];
  for (let n = 20; n < 34; n++) users.push(await signIn(t.app, n));
  const at = async (u: User, ip: string) => (await ask(u, ip)).statusCode;
  for (const u of users.slice(0, 5)) assert.equal(await at(u, "198.51.100.7"), 200);
  assert.equal(await at(users[5], "198.51.100.7"), 403);
  assert.equal(await at(users[0], "198.51.100.7"), 200, "who is in stays in");
  assert.equal(await at(users[5], "198.51.100.8"), 200, "another network is fine");

  const farm = users.slice(6, 12);
  await db.insert(wallets).values(farm.map((u) => ({ address: u.address, funder: "tz1farmer" })));
  const got = [];
  for (const [i, u] of farm.entries()) got.push(await at(u, `192.0.2.${i + 1}`));
  assert.deepEqual(got, [200, 200, 200, 200, 200, 403]);
  await db.update(wallets).set({ funderShared: true });
  assert.equal(await at(farm[5], "192.0.2.99"), 200, "an exchange pays many people");

  await db.insert(blockedAddresses).values({ address: users[13].address, source: "admin", reason: "test" });
  assert.ok([401, 403].includes(await at(users[13], "192.0.2.200")));
});

test("the network address is not kept, and everything is forgotten after 30 days", async () => {
  const rows = await db.select().from(dropPermits);
  assert.ok(rows.length > 10 && rows.every((r) => !/\d+\.\d+\.\d+/.test(r.source)));
  await db.update(dropPermits).set({ createdAt: new Date(Date.now() - 31 * 86_400_000) });
  await dropOldPermits(db);
  assert.equal((await db.select().from(dropPermits)).length, 0);
});
