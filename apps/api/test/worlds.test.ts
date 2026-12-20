import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import * as t from "../src/db/schema";
import { signIn, testApp } from "./helpers";

type App = Awaited<ReturnType<typeof testApp>>;
type User = Awaited<ReturnType<typeof signIn>>;

describe("games, sets, quests, artists and the journal", () => {
  let x: App, admin: User, player: User, other: User;
  const key: Record<string, string> = {};
  const GAME = "arena-boards";

  const call = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, as?: User | string) => {
    const r = await x.app.inject({ method, url, payload, ...(typeof as === "string" ? { headers: { "x-api-key": as } } : as ? { cookies: as.cookies } : {}) });
    return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : r.body };
  };
  const contractOf = async (slug: string) => (await x.database.db.select().from(t.collections).where(eq(t.collections.slug, slug)))[0].contract;
  const give = async (slug: string, tokenId: number, owner: string) => {
    const contract = await contractOf(slug);
    await x.database.db.delete(t.holdings).where(and(eq(t.holdings.contract, contract), eq(t.holdings.tokenId, tokenId)));
    await x.database.db.insert(t.holdings).values({ contract, tokenId, owner, amount: 1 });
  };
  const tokens = async (slug: string) => x.database.db.select().from(t.tokens).where(eq(t.tokens.contract, await contractOf(slug)));

  before(async () => {
    const seen = await testApp();
    const a = await signIn(seen.app, 9);
    await seen.close();
    x = await testApp({ env: { ADMIN_ADDRESSES: a.address } });
    [admin, player, other] = [await signIn(x.app, 9), await signIn(x.app, 1), await signIn(x.app, 2)];
    for (const name of ["arena", "terracity"]) key[name] = (await call("POST", "/v1/me/api-keys", { name }, player)).body.key;
  });
  after(() => x.close());

  test("only keys that our team allowed can report", async () => {
    assert.equal((await call("POST", "/v1/partners/matches", {}, undefined)).status, 401);
    assert.equal((await call("POST", "/v1/partners/matches", {}, key.arena)).status, 403);
    assert.equal((await call("GET", "/v1/admin/keys", undefined, player)).status, 404);
    const { keys } = (await call("GET", "/v1/admin/keys", undefined, admin)).body;
    const id = (name: string) => keys.find((k: { name: string }) => k.name === name).id;
    assert.equal((await call("PUT", `/v1/admin/keys/${id("arena")}`, { scopes: ["everything"], dailyQuota: 100 }, admin)).status, 400);
    assert.equal((await call("PUT", `/v1/admin/keys/${id("arena")}`, { scopes: ["matches"], dailyQuota: 10_000 }, admin)).status, 200);
    assert.equal((await call("PUT", `/v1/admin/keys/${id("terracity")}`, { scopes: ["quests:terracity"], dailyQuota: 10_000 }, admin)).status, 200);
    assert.equal((await call("POST", "/v1/partners/events", { id: "1", address: player.address, event: "terracity.visit-property" }, key.arena)).status, 403);
    assert.equal((await call("POST", "/v1/partners/events", { id: "1", address: player.address, event: "arena.visit" }, key.terracity)).status, 403, "another name");
  });

  test("a match counts once, and only for items that the player holds", async () => {
    const [a, b] = (await tokens(GAME)).map((i) => i.tokenId);
    await give(GAME, a, player.address);
    const usage = async () => (await call("GET", `/v1/items/${GAME}/${a}/usage`)).body;
    const was = await usage();
    assert.equal(was.demo, true);
    const match = { id: "m1", game: "Backgammon", players: [{ address: player.address, result: "win", items: [{ slug: GAME, tokenId: a }, { slug: GAME, tokenId: b }] }, { address: other.address, result: "loss", items: [{ slug: GAME, tokenId: a }] }] };
    const r = (await call("POST", "/v1/partners/matches", match, key.arena)).body;
    assert.equal(r.counted, 1);
    assert.deepEqual(r.ignored.map((i: { address: string; tokenId: number }) => [i.address, i.tokenId]), [[player.address, b], [other.address, a]]);
    assert.equal((await call("POST", "/v1/partners/matches", match, key.arena)).body.repeated, true);
    const now = await usage();
    assert.equal(now.matches, was.matches + 1);
    assert.equal(now.wins, was.wins + 1);
    assert.equal((await call("POST", "/v1/partners/matches", { ...match, id: "m2", endedAt: "2099-01-01" }, key.arena)).status, 400);
    assert.equal((await call("GET", "/v1/items/azure-cove/1/usage")).status, 404);
  });

  test("an equipped item is no longer equipped once it is sold", async () => {
    const [a] = (await tokens(GAME)).map((i) => i.tokenId);
    const on = async () => (await call("GET", `/v1/items/${GAME}/${a}/usage`)).body.equippedBy;
    assert.equal(await on(), 0);
    assert.deepEqual((await call("PUT", "/v1/partners/equipped", { address: player.address, items: [{ slug: GAME, tokenId: a }] }, key.arena)).body, { equipped: 1 });
    assert.equal(await on(), 1);
    await give(GAME, a, other.address);
    assert.equal(await on(), 0);
  });

  test("a set shows held pieces and the cheapest of each gap", async () => {
    const [set] = (await call("GET", "/v1/sets?collection=liquen-dice-forge")).body.sets;
    assert.equal(set.pieces.length, 4);
    assert.ok(set.pieces.every((p: { supply: number }) => p.supply > 0));
    const dice = await tokens("liquen-dice-forge");
    const has = (material: string) => dice.filter((d) => d.traits.some((z) => z.type === "Material" && z.value === material));
    await give("liquen-dice-forge", has("Jade")[0].tokenId, player.address);
    const mine = (await call("GET", `/v1/sets?collection=liquen-dice-forge&address=${player.address}`)).body.sets[0];
    assert.equal(mine.held, 1);
    const piece = (n: string) => mine.pieces.find((p: { name: string }) => p.name === n);
    assert.equal(piece("Jade").held, `liquen-dice-forge:${has("Jade")[0].tokenId}`);
    const ember = piece("Ember");
    assert.equal(ember.supply, has("Ember").length);
    const listed = (await call("GET", "/v1/collections/liquen-dice-forge/items?status=listed&sort=low&limit=1&trait=Material:Ember")).body.items[0];
    if (listed) assert.deepEqual([ember.cheapest.key, ember.cheapest.price], [listed.key, listed.price]);
    else assert.equal(ember.cheapest, null);
    const gaps = mine.pieces.filter((p: { held: string | null }) => !p.held);
    if (gaps.every((p: { cheapest: object | null }) => p.cheapest)) assert.ok(Math.abs(mine.toComplete - gaps.reduce((a: number, p: { cheapest: { price: number } }) => a + p.cheapest.price, 0)) < 1e-6);
    else assert.equal(mine.toComplete, null);
  });

  test("an admin saves a set, and hears about pieces that nothing fits", async () => {
    const set = { name: "Two", collection: GAME, pieces: [{ name: "Walnut", traits: { Wood: "Walnut" } }, { name: "Marble", traits: { Wood: "Marble" } }] };
    assert.equal((await call("PUT", "/v1/admin/sets/two", set, player)).status, 404);
    assert.equal((await call("PUT", "/v1/admin/sets/two", { ...set, pieces: [{ name: "x" }, { name: "y" }] }, admin)).status, 400);
    assert.deepEqual((await call("PUT", "/v1/admin/sets/two", set, admin)).body.empty, ["Marble"]);
    assert.equal((await call("DELETE", "/v1/admin/sets/two", undefined, admin)).status, 200);
  });

  test("a quest across platforms gives a badge once everything is done", async () => {
    await call("PUT", "/v1/admin/quests/tour", { name: "Tour", badge: "Tourist", startsAt: "2026-01-01", steps: [{ kind: "event", event: "terracity.visit", count: 2, label: "Visit two properties" }, { kind: "play", count: 1 }, { kind: "hold", count: 1, category: "art" }] }, admin);
    const tour = async () => (await call("GET", `/v1/quests?address=${player.address}`)).body.quests.find((q: { slug: string }) => q.slug === "tour");
    const done = (q: { steps: { done: number }[] }) => q.steps.map((s) => s.done);
    assert.deepEqual(done(await tour()), [0, 1, 0]);
    for (const id of ["a", "a", "b", "c"]) await call("POST", "/v1/partners/events", { id, address: player.address, event: "terracity.visit" }, key.terracity);
    const art = "glass-bodies";
    await give(art, 1, player.address);
    assert.deepEqual(done(await tour()), [2, 1, 0], "a demo collection does not count");
    assert.equal((await call("POST", "/v1/me/quests/tour/claim", undefined, player)).status, 409);
    await x.database.db.update(t.collections).set({ indexed: true }).where(eq(t.collections.slug, art));
    assert.equal((await tour()).complete, true);
    assert.deepEqual((await call("POST", "/v1/me/quests/tour/claim", undefined, player)).body, { badge: "Tourist" });
    assert.equal((await call("POST", "/v1/me/quests/tour/claim", undefined, player)).status, 200);
    assert.deepEqual((await call("GET", `/v1/accounts/${player.address}/badges`)).body.badges.map((b: { badge: string }) => b.badge), ["Tourist"]);
    await give(art, 1, other.address);
    assert.ok((await tour()).awardedAt, "a badge stays");
    assert.equal((await call("POST", "/v1/me/quests/nothing/claim", undefined, player)).status, 404);
  });

  test("an artist's earnings leave out their own first sale", async () => {
    const contract = await contractOf("chromatic-strata");
    const [a] = await tokens("chromatic-strata");
    await x.database.db.update(t.tokens).set({ creator: player.address, royaltyBps: 1000 }).where(and(eq(t.tokens.contract, contract), eq(t.tokens.tokenId, a.tokenId)));
    await x.database.db.delete(t.activity).where(and(eq(t.activity.contract, contract), eq(t.activity.tokenId, a.tokenId)));
    const sale = { contract, tokenId: a.tokenId, kind: "sale" as const, xtzUsd: 0.5, level: 1 };
    const days = (n: number) => new Date(Date.now() - n * 86_400_000);
    await x.database.db.insert(t.activity).values([
      { ...sale, opHash: "o1", ts: days(9), fromAddr: player.address, toAddr: other.address, priceMutez: 10_000_000 },
      { ...sale, opHash: "o2", ts: days(5), fromAddr: other.address, toAddr: admin.address, priceMutez: 30_000_000 },
      { ...sale, opHash: "o3", ts: days(4), fromAddr: admin.address, toAddr: other.address, priceMutez: 900_000_000, excluded: true },
      { ...sale, opHash: "o4", ts: days(3), fromAddr: other.address, toAddr: admin.address, kind: "transfer" as const, priceMutez: null },
    ]);
    const f = (await call("GET", `/v1/accounts/${player.address}/artist`)).body;
    assert.deepEqual([f.works, f.sales, f.firstSales, f.royalties, f.royaltiesUsd, f.highestSale], [1, 2, 10, 3, 1.5, 30]);
    const p = (await call("GET", `/v1/items/chromatic-strata/${a.tokenId}/provenance`)).body;
    assert.equal(p.creator, player.address);
    assert.deepEqual(p.steps.map((s: { kind: string; to: string; price: number | null }) => [s.kind, s.to, s.price]), [["sale", other.address, 10], ["sale", admin.address, 30], ["sale", other.address, 900], ["transfer", admin.address, null]]);
    const works = (await call("GET", `/v1/accounts/${player.address}/items?by=creator`)).body;
    assert.equal(works.total, 1);
  });

  test("exhibitions are part of the profile, and other changes leave them alone", async () => {
    const shows = [{ title: "Layers", place: "Gallery One, Lisbon", year: 2025, url: "https://example.com/layers" }];
    assert.equal((await call("PUT", "/v1/me/profile", { displayName: "Ana", exhibitions: [{ ...shows[0], url: "javascript:alert(1)" }] }, player)).status, 400);
    await call("PUT", "/v1/me/profile", { displayName: "Ana", exhibitions: shows }, player);
    await call("PUT", "/v1/me/profile", { displayName: "Ana M." }, player);
    assert.deepEqual((await call("GET", `/v1/profiles/${player.address}`)).body.profile.exhibitions, shows);
  });

  test("drafts stay with the team until they are published", async () => {
    const a = { kind: "interview", title: "A talk", body: "Hello", author: "Team", collections: ["azure-cove"], publishedAt: null as string | null };
    assert.equal((await call("PUT", "/v1/admin/articles/a-talk", a, player)).status, 404);
    await call("PUT", "/v1/admin/articles/a-talk", a, admin);
    assert.equal((await call("GET", "/v1/articles/a-talk")).status, 404);
    assert.equal((await call("GET", "/v1/articles/a-talk", undefined, admin)).status, 200);
    await call("PUT", "/v1/admin/articles/a-talk", { ...a, publishedAt: "2099-01-01" }, admin);
    assert.equal((await call("GET", "/v1/articles/a-talk")).status, 404, "not yet");
    await call("PUT", "/v1/admin/articles/a-talk", { ...a, publishedAt: new Date(Date.now() - 1000).toISOString() }, admin);
    assert.equal((await call("GET", "/v1/articles/a-talk")).body.article.body, "Hello");
    const list = (await call("GET", "/v1/articles?collection=azure-cove")).body.articles;
    assert.deepEqual(list.map((l: { slug: string }) => l.slug), ["a-talk", "how-property-units-work"]);
    assert.equal(list[0].body, undefined);
  });

  test("the calendar of drops is valid iCalendar", async () => {
    const r = await x.app.inject("/v1/drops.ics");
    assert.match(String(r.headers["content-type"]), /^text\/calendar/);
    const lines = r.body.split("\r\n");
    assert.equal(lines[0], "BEGIN:VCALENDAR");
    assert.ok(lines.every((l) => Buffer.byteLength(l) <= 75), "folded");
    const coming = (await call("GET", "/v1/drops")).body.drops.filter((d: { startsInSec: number }) => d.startsInSec > -86_400);
    assert.equal(lines.filter((l) => l === "BEGIN:VEVENT").length, coming.length);
    assert.ok(coming.length > 0);
  });
});
