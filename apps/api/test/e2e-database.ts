// Prepares a database for the web app's end-to-end tests (apps/web/e2e): the
// demo catalogue, with two collections and one drop turned into on-chain ones.
// Usage: tsx test/e2e-database.ts <folder> <json: contracts, slug, home, wallet>

import { and, eq, sql } from "drizzle-orm";
import { openDatabase } from "../src/db/client";
import * as t from "../src/db/schema";
import { seedDemo } from "../src/db/seed";

const [dir, json] = process.argv.slice(2);
const { contracts, slug, home, wallet, guard } = JSON.parse(json) as { contracts: Record<string, string>; slug: string; home: string; wallet: string; guard: string };
const { db, migrate, close } = await openDatabase({ pgliteDir: dir });
await migrate();
await seedDemo(db);

/** Give a demo collection an address, as if it were deployed. Returns what it was. */
async function deploy(slug: string, contract: string) {
  const [c] = await db.select().from(t.collections).where(eq(t.collections.slug, slug));
  // The address is a key that other tables point to, so it changes with the checks off.
  await db.execute(sql`set session_replication_role = replica`);
  for (const table of [t.tokens, t.holdings, t.listings, t.offers, t.activity, t.rentDistributions]) await db.update(table).set({ contract }).where(eq(table.contract, c.contract));
  await db.update(t.collections).set({ contract, indexed: true }).where(eq(t.collections.slug, slug));
  await db.execute(sql`set session_replication_role = origin`);
  return c;
}
const c = await deploy(slug, contracts.art);
await deploy(home, contracts.property);
for (const table of [t.listings, t.offers]) await db.update(table).set({ marketplace: contracts.market }).where(eq(table.contract, contracts.art));

// Token 1: five units held by the test wallet, with an offer on it.
// Token 2: three units for sale by someone else.
const token = (id: number) => and(eq(t.listings.contract, contracts.art), eq(t.listings.tokenId, id));
const other = c.creatorAddr;
for (const id of [1, 2]) {
  await db.update(t.listings).set({ status: "cancelled" }).where(token(id));
  await db.delete(t.holdings).where(and(eq(t.holdings.contract, contracts.art), eq(t.holdings.tokenId, id)));
  await db.update(t.tokens).set({ maxSupply: 5 }).where(and(eq(t.tokens.contract, contracts.art), eq(t.tokens.tokenId, id)));
  await db.insert(t.holdings).values({ contract: contracts.art, tokenId: id, owner: id === 1 ? wallet : other, amount: 5 });
}
await db.insert(t.listings).values({ marketplace: contracts.market, id: 9001, contract: contracts.art, tokenId: 2, seller: other, priceMutez: 2_500_000, amount: 3 });
await db.insert(t.offers).values({ marketplace: contracts.market, id: 9002, kind: "item", contract: contracts.art, tokenId: 1, bidder: other, priceMutez: 4_000_000 });

// The wallet bought seven units of token 1 and sold two of them.
const deal = { contract: contracts.art, tokenId: 1, kind: "sale" as const, xtzUsd: 0.5 };
await db.insert(t.activity).values([
  { ...deal, opHash: "op-bought", ts: new Date(Date.now() - 20 * 86_400_000), fromAddr: other, toAddr: wallet, amount: 7, priceMutez: 2_000_000 },
  { ...deal, opHash: "op-sold", ts: new Date(Date.now() - 5 * 86_400_000), fromAddr: wallet, toAddr: other, amount: 2, priceMutez: 3_000_000 },
]);

const [drop] = await db.select().from(t.drops).where(eq(t.drops.category, "art")).limit(1);
await db
  .update(t.drops)
  .set({ name: "End-to-end drop", contract: contracts.art, tokenId: 1, dropsContract: contracts.drops, dropId: 4, priceMutez: 1_500_000, minted: 1, supply: 50, perWallet: 5, startsAt: new Date(Date.now() - 3_600_000), guard })
  .where(eq(t.drops.slug, drop.slug));

// Three payouts of the property: to collect, to share out, and to close.
const payout = { rentContract: contracts.rent, contract: contracts.property, tokenId: 1, snapshotLevel: 900, deadline: new Date(Date.now() + 300 * 86_400_000), openedAt: new Date(), xtzUsd: 0.5 };
await db.insert(t.rentDistributions).values([
  { ...payout, id: 1, period: "Q3 2026", totalMutez: 12_500_000, status: "final" },
  { ...payout, id: 2, period: "Q4 2026", totalMutez: 3_000_000, status: "open" },
  { ...payout, id: 3, period: "Extra", totalMutez: 1_000_000, status: "open" },
]);
await db.insert(t.rentShares).values([
  { rentContract: contracts.rent, distributionId: 1, holder: wallet, amountMutez: 12_500_000 },
  { rentContract: contracts.rent, distributionId: 3, holder: wallet, amountMutez: 1_000_000 },
]);

// The site waits for the indexer to reach an operation's block.
await db.insert(t.indexerState).values({ name: "main", level: 2_000_000_000 });
await close();
