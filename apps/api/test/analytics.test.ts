import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { activity, collections, collectionStatsDaily, holdings, listings, rentDistributions, rentShares, tokens } from "../src/db/schema";
import { ledger, type LedgerEvent } from "../src/ledger";
import { testApp } from "./helpers";

const ME = "tz1burnburnburnburnburnburnburjAYjjX";
const OTHER = "tz1Ke2h7sDdakHJQh8WX4Z372du1KChsksyU";
let n = 0;
const ev = (e: Partial<LedgerEvent>): LedgerEvent => ({ id: ++n, ts: new Date(2026, 0, n), kind: "sale", item: "a", from: OTHER, to: ME, amount: 1, priceMutez: 1_000_000, xtzUsd: 1, costBps: 0, ...e });

describe("ledger", () => {
  test("the oldest units are sold first, and fees come off the proceeds", () => {
    const { entries, positions } = ledger(ME, [
      ev({ amount: 2, priceMutez: 1_000_000, xtzUsd: 1 }),
      ev({ amount: 3, priceMutez: 2_000_000, xtzUsd: 0.5 }),
      ev({ from: ME, to: OTHER, amount: 4, priceMutez: 5_000_000, xtzUsd: 2, costBps: 1_000 }),
    ]);
    const sale = entries[2];
    assert.equal(sale.netMutez, 18_000_000);
    assert.equal(sale.costMutez, 6_000_000); // 2 × 1 + 2 × 2
    assert.equal(sale.gainMutez, 12_000_000);
    assert.deepEqual([sale.netUsd, sale.costUsd, sale.gainUsd], [36, 4, 32]);
    assert.deepEqual(positions, [{ item: "a", amount: 1, costMutez: 2_000_000, costUsd: 1 }]);
  });

  test("a cost that is not known stays unknown", () => {
    const { entries, positions } = ledger(ME, [
      ev({ kind: "transfer", priceMutez: null }),
      ev({ priceMutez: 3_000_000 }),
      ev({ from: ME, to: OTHER, amount: 1 }),
      ev({ from: ME, to: OTHER, amount: 1 }),
      ev({ from: ME, to: OTHER, amount: 1, item: "never seen arriving" }),
    ]);
    assert.deepEqual(entries.map((e) => e.side), ["receive", "buy", "sell", "sell", "sell"]);
    assert.deepEqual(entries.slice(2).map((e) => e.gainMutez), [null, -2_000_000, null]);
    assert.deepEqual(positions, []);
  });

  test("a gift ends a position without a gain, and moves to oneself change nothing", () => {
    const { entries, positions } = ledger(ME, [ev({ amount: 2 }), ev({ kind: "transfer", from: ME, to: ME, priceMutez: null }), ev({ kind: "transfer", from: ME, to: OTHER, priceMutez: null })]);
    assert.deepEqual(entries.map((e) => [e.side, e.gainMutez]), [["buy", null], ["send", null]]);
    assert.equal(positions[0].amount, 1);
  });
});

describe("analytics", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  const slug = "glass-bodies";
  let contract: string;
  const get = async (url: string) => (await t.app.inject(url)).json();
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

  before(async () => {
    t = await testApp();
    const { db } = t.database;
    [{ contract }] = await db.select().from(collections).where(eq(collections.slug, slug));
    await db.update(tokens).set({ name: "=cmd()", royaltyBps: 850 }).where(and(eq(tokens.contract, contract), eq(tokens.tokenId, 1)));
    const act = (e: Partial<typeof activity.$inferInsert>) => ({ opHash: "op", ts: ago(10), kind: "sale" as const, contract, tokenId: 1, fromAddr: OTHER, toAddr: ME, priceMutez: 10_000_000, xtzUsd: 0.5, ...e });
    await db.insert(activity).values([
      act({ amount: 3 }),
      act({ ts: ago(4), fromAddr: ME, toAddr: OTHER, priceMutez: 20_000_000, xtzUsd: 1, amount: 1 }),
      act({ ts: ago(2), tokenId: 2, kind: "transfer", priceMutez: null, xtzUsd: null }),
    ]);
    await db.insert(holdings).values([{ contract, tokenId: 1, owner: ME, amount: 2 }, { contract, tokenId: 2, owner: ME, amount: 1 }]).onConflictDoNothing();
    await db.insert(rentDistributions).values({ rentContract: "KT1rent", id: 1, contract, tokenId: 1, period: "Q4, 2026", snapshotLevel: 1, totalMutez: 1, deadline: ago(-9), openedAt: ago(3), xtzUsd: 2 });
    await db.insert(rentShares).values({ rentContract: "KT1rent", distributionId: 1, holder: ME, amountMutez: 1_500_000, claimedAt: ago(1) });
  });
  after(() => t.close());

  test("holder figures add up to what is held", async () => {
    const h = await get(`/v1/collections/${slug}/holders`);
    const rows = await t.database.db.select().from(holdings).where(eq(holdings.contract, contract));
    assert.equal(h.units, rows.reduce((a, r) => a + r.amount, 0));
    assert.equal(h.holders, new Set(rows.map((r) => r.owner)).size);
    assert.equal(h.bands.reduce((a: number, b: { holders: number }) => a + b.holders, 0), h.holders);
    assert.ok(h.top10Pct > 0 && h.top10Pct <= 100);
    assert.equal((await t.app.inject("/v1/collections/nope/holders")).statusCode, 404);
    const { sales } = await get(`/v1/collections/${slug}/sales?days=30`);
    assert.ok(sales.length >= 2);
    assert.deepEqual([...sales].sort((a: { at: string }, b: { at: string }) => a.at.localeCompare(b.at)), sales);
  });

  test("a portfolio shows value, cost and gains, and says what it does not know", async () => {
    const p = await get(`/v1/accounts/${ME}/portfolio`);
    const floors = await t.database.db.select().from(listings).where(and(eq(listings.contract, contract), eq(listings.status, "active")));
    const floor = Math.min(...floors.map((l) => l.priceMutez)) / 1e6;
    assert.equal(p.totals.value, +(floor * 3).toFixed(6));
    assert.equal(p.positions[0].cost, 20);
    assert.equal(p.positions[0].gain, +(floor * 2 - 20).toFixed(6));
    assert.equal(p.positions[1].cost, null);
    assert.equal(p.totals.unknownCost, 1);
    // 20 tez, less 1.5% and 8.5%, less the 10 it cost.
    assert.equal(p.totals.realised, 8);
    assert.equal(p.totals.realisedUsd, 13);
    assert.deepEqual([p.totals.rent, p.totals.rentUsd], [1.5, 3]);
  });

  test("past days use that day's holdings and floor", async () => {
    const { history } = await get(`/v1/accounts/${ME}/portfolio/history?days=30`);
    assert.equal(history.length, 30);
    const floors = new Map((await t.database.db.select().from(collectionStatsDaily).where(eq(collectionStatsDaily.slug, slug))).map((d) => [String(d.day), d.floorMutez! / 1e6]));
    const at = (days: number) => history.at(-1 - days) as { day: string; value: number };
    for (const [days, units] of [[0, 3], [3, 2], [6, 3], [15, 0]]) {
      const { day, value } = at(days);
      assert.equal(value, +(units * floors.get(day)!).toFixed(6), `${days} days ago`);
    }
  });

  test("the tax file has a line for each event, and names cannot become formulas", async () => {
    const year = ago(10).getUTCFullYear();
    const res = await t.app.inject(`/v1/accounts/${ME}/tax.csv?year=${year}`);
    assert.match(String(res.headers["content-type"]), /^text\/csv/);
    const lines = res.body.trim().split("\r\n");
    assert.equal(lines.length, 5);
    assert.deepEqual(lines.slice(1).map((l) => l.split(",")[1]), ["buy", "sell", "receive", "rent"]);
    assert.match(lines[2], /,'=cmd\(\),1,20,20,2,18,10,8,1,18,5,13,op$/);
    assert.match(lines[4], /"Q4, 2026"/);
    assert.equal((await t.app.inject(`/v1/accounts/${ME}/tax.csv?year=${year - 1}`)).body.trim().split("\r\n").length, 1);
    assert.equal((await t.app.inject("/v1/accounts/nope/tax.csv")).statusCode, 400);
  });
});
