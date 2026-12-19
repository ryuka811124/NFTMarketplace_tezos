import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { COLLECTIONS, fakeAddr } from "../src/demo/catalogue";
import { activity, collections, collectionStats, holdings, indexerState, listings, offers, tokens } from "../src/db/schema";
import { indexOnce, refreshStats } from "../src/indexer/indexer";
import type { Tzkt, TzktEvent, TzktToken, TzktTransfer } from "../src/indexer/tzkt";
import { testApp } from "./helpers";

const FA2 = fakeAddr(1, "KT1");
const MARKET = fakeAddr(2, "KT1");
const [alice, bob, carol] = [fakeAddr(10), fakeAddr(11), fakeAddr(12)];
const ts = (level: number) => new Date(Date.UTC(2026, 11, 1) + level * 6000).toISOString();

const transfer = (id: number, level: number, tokenId: number, from: string | null, to: string, txId: number): TzktTransfer => ({
  id, level, timestamp: ts(level), token: { contract: { address: FA2 }, tokenId: String(tokenId) },
  ...(from ? { from: { address: from } } : {}), to: { address: to }, amount: "1", transactionId: txId,
});
const token = (id: number, tokenId: number, level: number, attrs: [string, string][]): TzktToken => ({
  id, contract: { address: FA2 }, tokenId: String(tokenId), firstLevel: level, lastLevel: level,
  metadata: { name: `Piece ${tokenId}`, displayUri: `ipfs://Qm${tokenId}`, attributes: attrs.map(([name, value]) => ({ name, value })) },
});
const event = (id: number, level: number, tag: string, payload: object, txId: number): TzktEvent => ({
  id, level, timestamp: ts(level), contract: { address: MARKET }, tag, payload, transactionId: txId,
});

const HISTORY = {
  head: 110,
  transfers: [
    transfer(1, 100, 1, null, alice, 10),
    transfer(2, 101, 2, null, bob, 11),
    transfer(3, 105, 1, alice, carol, 50), // the sale's token transfer
  ],
  tokens: [token(1, 1, 100, [["Palette", "Dusk"], ["Frame", "Gold"]]), token(2, 2, 101, [["Palette", "Dawn"], ["Frame", "Gold"]])],
  events: [
    event(1, 102, "list", { listing_id: "1", fa2: FA2, token_id: "1", seller: alice, price: "5000000", amount: "1", expiry: null }, 20),
    event(2, 105, "buy", { listing_id: "1", buyer: carol, amount: "1", price: "5000000" }, 50),
    event(3, 106, "offer", { offer_id: "1", fa2: FA2, token_id: "2", bidder: carol, price: "2000000", expiry: null }, 60),
    event(4, 107, "cancel_offer", { offer_id: "1" }, 61),
    event(5, 107, "offer", { offer_id: "2", fa2: FA2, token_id: null, bidder: alice, price: "3000000", expiry: null }, 62),
    event(6, 109, "list", { listing_id: "2", fa2: FA2, token_id: "2", seller: bob, price: "9000000", amount: "1", expiry: null }, 70),
  ],
};

function fakeTzkt(h = HISTORY): Tzkt & { calls: number } {
  const inRange = <T extends { level?: number; lastLevel?: number; id: number }>(rows: T[], q: { fromLevel: number; toLevel: number; afterId?: number; limit: number }) =>
    rows
      .filter((r) => { const l = r.level ?? r.lastLevel!; return l >= q.fromLevel && l <= q.toLevel && r.id > (q.afterId ?? 0); })
      .slice(0, q.limit);
  const api = {
    calls: 0,
    headLevel: async () => h.head,
    firstActivity: async () => 100,
    transfers: async (q: Parameters<Tzkt["transfers"]>[0]) => (api.calls++, inRange(h.transfers, q)),
    tokens: async (q: Parameters<Tzkt["tokens"]>[0]) => inRange(h.tokens, q),
    events: async (q: Parameters<Tzkt["events"]>[0]) => inRange(h.events, q),
    operationHashes: async (ids: number[]) => new Map(ids.map((id) => [id, `oo${id}`])),
    usdQuotes: async (levels: number[]) => new Map(levels.map((l) => [l, 0.2])),
  };
  return api;
}

describe("chain indexer", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  before(async () => {
    t = await testApp();
    await t.database.db.insert(collections).values({
      slug: "real-art", contract: FA2, name: "Real Art", category: "art", creator: "Ada", creatorAddr: alice,
      supply: 2, indexed: true,
      display: { style: "strata", palette: ["#000"], cover: "x", itemNoun: "Piece", traitSpec: {} },
    });
  });
  after(async () => t.close());
  const db = () => t.database.db;

  test("indexes final levels in chunks and stops two levels behind the head", async () => {
    const last = await indexOnce(db(), fakeTzkt(), { marketplace: MARKET, chunk: 3 });
    assert.equal(last, 108);
    const [state] = await db().select().from(indexerState);
    assert.equal(state.level, 108);
    const pending = await db().select().from(listings).where(and(eq(listings.marketplace, MARKET), eq(listings.id, 2)));
    assert.equal(pending.length, 0, "a listing in a block that is not final yet is not indexed");
  });

  test("ownership follows transfers", async () => {
    const rows = await db().select().from(holdings).where(eq(holdings.contract, FA2));
    const owner = (id: number) => rows.filter((r) => r.tokenId === id).map((r) => r.owner);
    assert.deepEqual(owner(1), [carol]);
    assert.deepEqual(owner(2), [bob]);
  });

  test("a sale is recorded once, as a sale, with its USD rate", async () => {
    const rows = await db().select().from(activity).where(eq(activity.contract, FA2));
    assert.deepEqual(rows.map((r) => r.kind).sort(), ["list", "mint", "mint", "offer", "sale"]);
    const sale = rows.find((r) => r.kind === "sale")!;
    assert.deepEqual([sale.fromAddr, sale.toAddr, sale.priceMutez, sale.xtzUsd], [alice, carol, 5_000_000, 0.2]);
    const [l] = await db().select().from(listings).where(and(eq(listings.marketplace, MARKET), eq(listings.id, 1)));
    assert.equal(l.status, "sold");
    const [tk] = await db().select().from(tokens).where(and(eq(tokens.contract, FA2), eq(tokens.tokenId, 1)));
    assert.equal(tk.lastSaleMutez, 5_000_000);
  });

  test("offers open and cancel", async () => {
    const rows = await db().select().from(offers).where(eq(offers.contract, FA2));
    assert.deepEqual(rows.map((o) => [o.id, o.kind, o.status]).sort(), [[1, "item", "cancelled"], [2, "collection", "active"]]);
  });

  test("token metadata becomes names, media, trait rarity and rank", async () => {
    const rows = await db().select().from(tokens).where(eq(tokens.contract, FA2));
    const one = rows.find((r) => r.tokenId === 1)!;
    assert.equal(one.name, "Piece 1");
    assert.equal(one.media, "ipfs://Qm1");
    assert.deepEqual(one.traits.map((x) => x.rarity), [50, 100]);
    assert.deepEqual(rows.map((r) => r.rank).sort(), [1, 2]);
  });

  test("running again indexes nothing twice", async () => {
    const before = (await db().select().from(activity)).length;
    assert.equal(await indexOnce(db(), fakeTzkt(), { marketplace: MARKET }), 108);
    assert.equal((await db().select().from(activity)).length, before);
  });

  test("new blocks continue from the saved level", async () => {
    assert.equal(await indexOnce(db(), fakeTzkt({ ...HISTORY, head: 112 }), { marketplace: MARKET }), 110);
    assert.equal((await db().select().from(listings).where(and(eq(listings.marketplace, MARKET), eq(listings.id, 2)))).length, 1);
  });

  test("stats are computed for indexed collections only, one spark point a day", async () => {
    const demo = COLLECTIONS[0].slug;
    const [demoBefore] = await db().select().from(collectionStats).where(eq(collectionStats.slug, demo));
    await refreshStats(db(), new Date("2026-12-19T10:00:00Z"));
    await refreshStats(db(), new Date("2026-12-19T11:00:00Z"));
    const [s] = await db().select().from(collectionStats).where(eq(collectionStats.slug, "real-art"));
    assert.equal(s.volTotalMutez, 5_000_000);
    assert.equal(s.owners, 2);
    assert.equal(s.listedPct, 50);
    assert.deepEqual(s.spark, [9]);
    const [demoAfter] = await db().select().from(collectionStats).where(eq(collectionStats.slug, demo));
    assert.deepEqual(demoAfter, demoBefore, "demo collections keep their figures");
  });

  test("the API serves indexed data", async () => {
    const res = (await t.app.inject({ url: "/v1/collections/real-art" })).json();
    assert.equal(res.collection.floor, 9);
    assert.equal(res.collection.topOffer, 3);
    const item = (await t.app.inject({ url: "/v1/items/real-art/1" })).json();
    assert.equal(item.item.owner, carol);
    assert.equal(item.item.lastSale, 5);
    assert.equal(item.item.photo, "ipfs://Qm1");
  });

  test("a sale of several editions keeps the rest listed and counts every unit in volume", async () => {
    const history = {
      ...HISTORY,
      head: 116,
      events: [
        ...HISTORY.events,
        event(7, 111, "list", { listing_id: "3", fa2: FA2, token_id: "2", seller: bob, price: "1000000", amount: "4", expiry: null }, 80),
        event(8, 113, "buy", { listing_id: "3", buyer: alice, amount: "3", price: "1000000" }, 81),
      ],
    };
    assert.equal(await indexOnce(db(), fakeTzkt(history), { marketplace: MARKET }), 114);
    const [l] = await db().select().from(listings).where(and(eq(listings.marketplace, MARKET), eq(listings.id, 3)));
    assert.equal(l.amount, 1);
    assert.equal(l.status, "active");
    const [sale] = await db().select().from(activity).where(and(eq(activity.contract, FA2), eq(activity.opHash, "oo81")));
    assert.equal(sale.amount, 3);
    assert.equal(sale.priceMutez, 1_000_000);
    await refreshStats(db(), new Date("2026-12-19T12:00:00Z"));
    const [s] = await db().select().from(collectionStats).where(eq(collectionStats.slug, "real-art"));
    assert.equal(s.volTotalMutez, 8_000_000);
  });
});
