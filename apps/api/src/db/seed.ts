// Loads the demo catalogue (the same one the front end ships) into an empty
// database, so the API serves real queries before any contract is live.
// On a database the indexer fills, leave SEED_DEMO off.

import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { COLLECTIONS, DROPS, fakeAddr, fakeOpHash, getActivity, getItems, hashStr, XTZ_USD } from "@terrastra/shared";
import type { Db } from "./client";
import { activity, collectionStats, collections, drops, holdings, listings, offers, tokens } from "./schema";

export const toMutez = (tez: number) => Math.round(tez * 1_000_000);
/** Seeded listings and offers belong to no contract. */
export const DEMO_MARKETPLACE = "demo";

export async function isEmpty(db: Db) {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(collections);
  return row.n === 0;
}

export async function seedDemo(db: Db, now = new Date()) {
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
  const hoursAhead = (h: number) => new Date(now.getTime() + h * 3_600_000);
  let listingId = 1;
  let offerId = 1;

  await db.transaction(async (tx) => {
    for (const c of COLLECTIONS) {
      await tx.insert(collections).values({
        slug: c.slug,
        contract: c.contract,
        name: c.name,
        category: c.category,
        creator: c.creator,
        creatorAddr: c.creatorAddr,
        verified: c.verified,
        description: c.description,
        supply: c.supply,
        royaltyPct: c.royalty,
        display: {
          style: c.style,
          palette: c.palette,
          cover: c.cover,
          itemNoun: c.itemNoun,
          traitSpec: c.traitSpec,
          badge: c.badge,
          estate: c.estate,
          game: c.game,
        },
      });
      await tx.insert(collectionStats).values({
        slug: c.slug,
        floorChangePct: c.floorChange,
        vol1dMutez: toMutez(c.vol1d),
        volTotalMutez: toMutez(c.volTotal),
        sales1d: c.sales1d,
        owners: c.owners,
        listedPct: c.listedPct,
        spark: c.spark,
      });
      // The best collection-wide offer is what the explore table shows.
      await tx.insert(offers).values({
        marketplace: DEMO_MARKETPLACE,
        id: offerId++,
        kind: "collection",
        contract: c.contract,
        bidder: fakeAddr(hashStr(c.slug) + 7),
        priceMutez: toMutez(c.topOffer),
        expiresAt: hoursAhead(72),
      });

      const items = getItems(c.slug);
      if (items.length) {
        await tx.insert(tokens).values(
          items.map((it) => ({
            contract: c.contract,
            tokenId: it.id,
            name: it.name,
            seed: it.seed,
            media: it.photo,
            traits: it.traits,
            rank: it.rank,
            units: it.units ?? null,
            likes: it.likes,
            lastSaleMutez: it.lastSale == null ? null : toMutez(it.lastSale),
          })),
        );
        await tx.insert(holdings).values(
          items.map((it) => ({ contract: c.contract, tokenId: it.id, owner: it.owner, amount: it.units ?? 1 })),
        );
      }
      const listed = items.filter((it) => it.price != null);
      if (listed.length) {
        await tx.insert(listings).values(
          listed.map((it) => ({
            marketplace: DEMO_MARKETPLACE,
            id: listingId++,
            contract: c.contract,
            tokenId: it.id,
            seller: it.owner,
            priceMutez: toMutez(it.price!),
            amount: it.units ?? 1,
            expiresAt: hoursAhead(it.endsInH),
          })),
        );
      }
      const offered = items.filter((it) => it.topOffer != null);
      if (offered.length) {
        await tx.insert(offers).values(
          offered.map((it) => ({
            marketplace: DEMO_MARKETPLACE,
            id: offerId++,
            kind: "item" as const,
            contract: c.contract,
            tokenId: it.id,
            bidder: fakeAddr(it.seed + 11),
            priceMutez: toMutez(it.topOffer!),
            expiresAt: hoursAhead(48),
          })),
        );
      }
      const events = getActivity(c.slug, 30);
      if (events.length) {
        await tx.insert(activity).values(
          events.map((a, i) => ({
            opHash: fakeOpHash(hashStr(c.slug) + i),
            ts: minutesAgo(a.agoMin),
            kind: a.kind,
            contract: c.contract,
            tokenId: a.itemId,
            fromAddr: a.from,
            toAddr: a.to,
            priceMutez: a.price == null ? null : toMutez(a.price),
            xtzUsd: XTZ_USD,
          })),
        );
      }
    }

    for (const d of DROPS) {
      await tx.insert(drops).values({
        slug: d.slug,
        name: d.name,
        creator: d.creator,
        category: d.category,
        priceMutez: toMutez(d.price),
        supply: d.supply,
        minted: d.minted,
        perWallet: d.perWallet,
        startsAt: new Date(now.getTime() + d.startsInSec * 1000),
        media: d.photo,
        blurb: d.blurb,
        display: { style: d.style, palette: d.palette },
      });
    }
  });
}

// `npm run db:seed` seeds an empty database.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { loadConfig } = await import("../config");
  const { openDatabase } = await import("./client");
  const config = loadConfig();
  const database = await openDatabase({ url: config.DATABASE_URL, pgliteDir: config.PGLITE_DIR });
  await database.migrate();
  if (await isEmpty(database.db)) {
    await seedDemo(database.db);
    console.log("Demo catalogue loaded.");
  } else {
    console.log("Database already has collections; nothing seeded.");
  }
  await database.close();
}
