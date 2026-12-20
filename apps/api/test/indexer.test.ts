import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq } from "drizzle-orm";
import { COLLECTIONS, fakeAddr } from "../src/demo/catalogue";
import {
  activity, allowlist, collections, collectionStats, drops, holdings, indexerState, listings, offers, rentDistributions, rentShares, tokens,
} from "../src/db/schema";
import { indexOnce, refreshStats } from "../src/indexer/indexer";
import { tzktClient, type Tzkt, type TzktEvent, type TzktToken, type TzktTransfer } from "../src/indexer/tzkt";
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
    events: async (q: Parameters<Tzkt["events"]>[0]) => inRange(h.events.filter((e) => q.contracts.includes(e.contract.address)), q),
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
    const [state] = await db().select().from(indexerState).where(eq(indexerState.name, "main"));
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

  test("trait offers cover the named tokens, and show on their pages", async () => {
    const history = {
      ...HISTORY,
      head: 120,
      events: [event(20, 115, "offer", { offer_id: "9", fa2: FA2, token_id: null, token_ids: ["1"], criteria: "Palette: Dusk", bidder: bob, price: "4000000", expiry: null }, 90)],
    };
    await indexOnce(db(), fakeTzkt(history), { marketplace: MARKET });
    const one = (await t.app.inject({ url: "/v1/items/real-art/1" })).json();
    assert.deepEqual(one.offers[0], { marketplace: MARKET, id: 9, kind: "trait", criteria: "Palette: Dusk", bidder: bob, price: 4, expiresAt: null });
    assert.equal(one.item.topOffer, 4);
    const two = (await t.app.inject({ url: "/v1/items/real-art/2" })).json();
    assert.ok(!two.offers.some((o: { id: number }) => o.id === 9));
    const ids = (await t.app.inject({ url: "/v1/collections/real-art/token-ids?trait=Palette:Dusk" })).json();
    assert.deepEqual(ids, { ids: [1], total: 1 });
    const received = (await t.app.inject({ url: `/v1/accounts/${carol}/offers?side=received` })).json();
    assert.equal(received.offers[0].id, 9);
    assert.equal(received.offers[0].itemKey, "real-art:1");
    const made = (await t.app.inject({ url: `/v1/accounts/${bob}/offers` })).json();
    assert.equal(made.offers.length, 1);
  });

  test("drops, the registry and rent are followed, each from its own contract only", async () => {
    const [DROPS, REGISTRY, RENT] = [3, 4, 5].map((n) => fakeAddr(n, "KT1"));
    const from = (contract: string, id: number, level: number, tag: string, payload: object) => ({ ...event(id, level, tag, payload, id), contract: { address: contract } });
    const history = {
      head: 130,
      tokens: [token(3, 3, 122, [["Palette", "Dusk"]])],
      transfers: [{ ...transfer(30, 124, 3, null, alice, 43), amount: "2" }],
      events: [
        from(FA2, 40, 121, "create", { token_id: "3", creator: alice, max_supply: "10", royalty_receiver: alice, royalty_bps: "750" }),
        from(FA2, 41, 121, "buy", { listing_id: "3", buyer: carol, amount: "1", price: "1" }), // an impostor
        from(DROPS, 42, 122, "drop", { drop_id: "1", fa2: FA2, token_id: "3", serial: false, price: "2000000", supply: "10", per_wallet: "2", start: ts(120), end: null, receiver: alice, guard: "edpkguard" }),
        from(DROPS, 43, 124, "drop_mint", { drop_id: "1", buyer: alice, amount: "2", price: "2000000", first_token_id: "3" }),
        from(REGISTRY, 44, 124, "status", { address: alice, tier: "2", expiry: null }),
        from(REGISTRY, 45, 125, "blocked", { address: alice, blocked: true }),
        from(RENT, 46, 125, "rent_open", { id: "1", token: FA2, token_id: "0", period: "2026-11", snapshot_level: "120", total: "9000000", deadline: "2028-01-01T00:00:00Z" }),
        from(RENT, 47, 126, "rent_share", { id: "1", holder: alice, amount: "4000000" }),
        from(RENT, 48, 126, "rent_share", { id: "1", holder: bob, amount: "5000000" }),
        from(RENT, 49, 127, "rent_final", { id: "1" }),
        from(RENT, 50, 128, "rent_claim", { id: "1", holder: alice, amount: "4000000" }),
      ],
    };
    await indexOnce(db(), fakeTzkt(history as never), { marketplace: MARKET, drops: DROPS, registry: REGISTRY, rent: RENT });
    const [l] = await db().select().from(listings).where(and(eq(listings.marketplace, MARKET), eq(listings.id, 3)));
    assert.equal(l.amount, 1, "a buy event from another contract changes nothing");
    const [tok] = await db().select().from(tokens).where(and(eq(tokens.contract, FA2), eq(tokens.tokenId, 3)));
    assert.deepEqual([tok.creator, tok.royaltyBps, tok.maxSupply, tok.name], [alice, 750, 10, "Piece 3"]);
    const [d] = await db().select().from(drops).where(eq(drops.slug, "drop-1"));
    assert.deepEqual([d.minted, d.supply, d.perWallet, d.priceMutez], [2, 10, 2, 2_000_000]);
    const [mint] = await db().select().from(activity).where(and(eq(activity.contract, FA2), eq(activity.tokenId, 3)));
    assert.deepEqual([mint.kind, mint.priceMutez, mint.amount], ["mint", 2_000_000, 2]);
    const live = (await t.app.inject({ url: "/v1/drops" })).json().drops.find((x: { slug: string }) => x.slug === "drop-1");
    assert.deepEqual(live.sale, { contract: DROPS, dropId: 1, token: FA2, tokenId: 3, collection: "real-art", guarded: true });
    const [status] = await db().select().from(allowlist);
    assert.deepEqual([status.tier, status.blocked], [2, true]);
    const [dist] = await db().select().from(rentDistributions);
    assert.equal(dist.status, "final");
    const shares = await db().select().from(rentShares);
    assert.equal(shares.find((s) => s.holder === alice)!.claimedAt != null, true);
    assert.equal(shares.find((s) => s.holder === bob)!.claimedAt, null);
  });

  test("a collection added later catches up on its earlier blocks, without counting sales twice", async () => {
    const late = fakeAddr(9, "KT1");
    await db().insert(collections).values({
      slug: "late", contract: late, name: "Late", category: "art", creator: "Ada", creatorAddr: alice, supply: 0, indexed: true,
      display: { style: "strata", palette: ["#000"], cover: "x", itemNoun: "Piece", traitSpec: {} },
    });
    const of = <T extends { contract?: { address: string } }>(x: T) => ({ ...x, contract: { address: late } });
    const history = {
      head: 131,
      tokens: [of(token(60, 1, 103, []))],
      transfers: [{ ...transfer(61, 103, 1, null, bob, 61), token: { contract: { address: late }, tokenId: "1" } }],
      events: [],
    };
    await indexOnce(db(), fakeTzkt(history), { marketplace: MARKET });
    const [h] = await db().select().from(holdings).where(eq(holdings.contract, late));
    assert.equal(h.owner, bob);
    const sales = await db().select().from(activity).where(and(eq(activity.contract, FA2), eq(activity.opHash, "oo50")));
    assert.deepEqual(sales.map((s) => s.kind), ["sale"]);
  });
});

test("a contract nobody used has no first activity, but an outage is an error", async () => {
  const server = createServer((req, res) => {
    if (req.url!.includes("KT1none")) res.writeHead(204).end();
    else if (req.url!.includes("KT1used")) res.end("812");
    else res.writeHead(503).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const tzkt = tzktClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { retries: 0 });
  assert.equal(await tzkt.firstActivity("KT1none"), null);
  assert.equal(await tzkt.firstActivity("KT1used"), 812);
  await assert.rejects(tzkt.firstActivity("KT1down"), /503/);
  server.close();
});
