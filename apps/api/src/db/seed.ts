// Loads the demo catalogue (src/demo) into an empty
// database, so the API serves real queries before any contract is live.
// On a database the indexer fills, leave SEED_DEMO off.

import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { COLLECTIONS, DROPS, fakeAddr, fakeOpHash, getActivity, getItems, priceHistory, volumeHistory, XTZ_USD } from "../demo/catalogue";
import { hashStr, mulberry32 } from "@terrastra/shared";
import type { Db } from "./client";
import { DEMO_ARTICLES, DEMO_QUESTS, DEMO_SETS, demoMatches } from "../demo/worlds";
import { activity, articles, collectionStats, collectionStatsDaily, collections, drops, holdings, itemSets, listings, matches, matchItems, offers, propertyUpdates, quests, rentDistributions, tokens } from "./schema";

export const toMutez = (tez: number) => Math.round(tez * 1_000_000);
/** Seeded listings and offers belong to no contract. */
export const DEMO_MARKETPLACE = "demo";

export const utcDay = (d: Date) => d.toISOString().slice(0, 10);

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
      if (c.estate) {
        const e = c.estate;
        const quarters = [4, 3, 2, 1].map((q) => ({ q, at: new Date(now.getTime() - (q * 91 - 20) * 86_400_000) }));
        await tx.insert(propertyUpdates).values(
          quarters.map(({ q, at }) => ({
            slug: c.slug,
            day: utcDay(at),
            valuationUsd: Math.round((e.valuationUsd * (1 - (q - 1) * 0.011)) / 1000) * 1000,
            occupancyPct: Math.min(100, e.occupancy + ((q * 3) % 5) - 2 * (q === 1 ? 0 : 1)),
            nextPayout: utcDay(new Date(at.getTime() + 91 * 86_400_000)),
            areaRentUsd: +(18 + (c.slug.length % 7) * 2.4 + (4 - q) * 0.3).toFixed(1),
            areaVacancyPct: +(4 + (c.slug.length % 5) * 0.9 - (4 - q) * 0.1).toFixed(1),
            source: "Demo figures",
            by: c.creatorAddr,
          })),
        );
        await tx.insert(rentDistributions).values(
          quarters.map(({ q, at }) => ({
            rentContract: `demo:${c.slug}`,
            id: 5 - q,
            contract: c.contract,
            tokenId: 0,
            period: `Q${Math.floor(at.getUTCMonth() / 3) + 1} ${at.getUTCFullYear()}`,
            snapshotLevel: 0,
            totalMutez: toMutez((e.valuationUsd * (e.targetYield / 100) * (0.23 + (4 - q) * 0.008)) / XTZ_USD),
            status: "final" as const,
            deadline: new Date(at.getTime() + 400 * 86_400_000),
            openedAt: at,
            xtzUsd: XTZ_USD,
          })),
        );
      }
      // Ninety days of history, ending on today's figures.
      const floors = priceHistory(c.slug.length * 77, c.floor, 90);
      const volumes = volumeHistory(c.slug.length * 13, c.vol1d, 90);
      const scale = c.floor / floors[floors.length - 1];
      await tx.insert(collectionStatsDaily).values(
        floors.map((f, i) => {
          const today = i === floors.length - 1;
          return {
            slug: c.slug,
            day: utcDay(minutesAgo((floors.length - 1 - i) * 1440)),
            floorMutez: toMutez(f * scale),
            volMutez: toMutez(today ? c.vol1d : volumes[i]),
            sales: today ? c.sales1d : Math.max(1, Math.round((volumes[i] / c.vol1d) * c.sales1d)),
            owners: c.owners,
            listedPct: c.listedPct,
          };
        }),
      );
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
          // A demo property lot is one token, sold whole: its price is for all its units.
          items.map((it) => ({ contract: c.contract, tokenId: it.id, owner: it.owner, amount: 1 })),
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
            amount: 1,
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
      // Older sales, so every item that has sold has a price history. The last
      // one is the item's last sale.
      const past = items.flatMap((it) => {
        if (it.lastSale == null) return [];
        const r = mulberry32(it.seed);
        const n = 2 + Math.floor(r() * 5);
        return Array.from({ length: n }, (_, i) => ({
          opHash: fakeOpHash(it.seed + i + 1),
          ts: minutesAgo(Math.round((4 + (n - 1 - i) * (80 / n) + r() * 5) * 1440)),
          kind: "sale" as const,
          contract: c.contract,
          tokenId: it.id,
          fromAddr: fakeAddr(it.seed + i),
          toAddr: i === n - 1 ? it.owner : fakeAddr(it.seed + i + 1),
          priceMutez: toMutez(i === n - 1 ? it.lastSale! : it.lastSale! * (0.7 + r() * 0.35)),
          xtzUsd: XTZ_USD,
        }));
      });
      if (past.length) await tx.insert(activity).values(past.sort((a, b) => a.ts.getTime() - b.ts.getTime()));
      const events = getActivity(c.slug, 30);
      // Newest first: an item's latest sale or transfer went to its owner.
      const ownerOf = new Map(items.map((it) => [it.id, it.owner]));
      const settled = new Set<number>();
      for (const a of events) {
        if ((a.kind !== "sale" && a.kind !== "transfer") || settled.has(a.itemId)) continue;
        settled.add(a.itemId);
        a.to = ownerOf.get(a.itemId) ?? a.to;
      }
      if (events.length) {
        await tx.insert(activity).values(
          // Oldest first, so ids and times run the same way.
          events.reverse().map((a, i) => ({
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

    for (const c of COLLECTIONS.filter((x) => x.category === "games")) {
      const played = demoMatches(c.slug, getItems(c.slug), 400, now);
      const added = await tx.insert(matches).values(played.map(({ ref, game, endedAt }) => ({ ref, game, endedAt }))).returning({ id: matches.id, ref: matches.ref });
      const idOf = new Map(added.map((m) => [m.ref, m.id]));
      await tx.insert(matchItems).values(played.flatMap((m) => m.players.map((p) => ({ matchId: idOf.get(m.ref)!, contract: c.contract, tokenId: p.id, address: p.owner, result: p.result }))));
    }
    await tx.insert(itemSets).values(DEMO_SETS.map(({ endsInDays, ...s }) => ({ ...s, endsAt: endsInDays ? hoursAhead(endsInDays * 24) : null })));
    await tx.insert(quests).values(DEMO_QUESTS);
    await tx.insert(articles).values(
      DEMO_ARTICLES.map(({ daysAgo, cover, ...a }) => ({ ...a, cover: COLLECTIONS.find((c) => c.slug === cover)!.cover, author: "The Terrastra team", publishedAt: hoursAhead(-24 * daysAgo) })),
    );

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
