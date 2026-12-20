// Read queries for the catalogue, in the shapes the front end
// renders (Collection, Item, Activity, Drop from @terrastra/shared).

import { and, eq, sql, type SQL } from "drizzle-orm";
import type { Activity, Collection, Drop, Item } from "@terrastra/shared";
import { rowsOf, type Db } from "./db/client";
import { tokens, type CollectionDisplay, type TokenTrait } from "./db/schema";

const tez = (mutez: number | string | null | undefined) => (mutez == null ? null : Number(mutez) / 1_000_000);
const likePattern = (q: string) => `%${q.replace(/[%_\\]/g, (m) => "\\" + m)}%`;

/* ------------------------------------------------------------ Collections */

interface CollectionRow {
  slug: string;
  contract: string;
  name: string;
  category: Collection["category"];
  creator: string;
  creatorAddr: string;
  verified: boolean;
  description: string;
  supply: number;
  royaltyPct: number;
  display: CollectionDisplay;
  indexed: boolean;
  floorChangePct: number | null;
  vol1dMutez: string | null;
  volTotalMutez: string | null;
  sales1d: number | null;
  owners: number | null;
  listedPct: number | null;
  spark: number[] | null;
  floorMutez: string | null;
  topOfferMutez: string | null;
  vol1hMutez: string | null;
  sales1h: number | null;
  vol7dMutez: string | null;
  sales7d: number | null;
  vol30dMutez: string | null;
  sales30d: number | null;
  floor7dMutez: string | null;
  floor30dMutez: string | null;
}

const collectionSelect = sql`
  SELECT c.slug, c.contract, c.name, c.category, c.creator, c.creator_addr AS "creatorAddr", c.verified,
         c.description, c.supply, c.royalty_pct AS "royaltyPct", c.display, c.indexed,
         s.floor_change_pct AS "floorChangePct", s.vol_1d_mutez AS "vol1dMutez", s.vol_total_mutez AS "volTotalMutez",
         s.sales_1d AS "sales1d", s.owners, s.listed_pct AS "listedPct", s.spark,
         (SELECT min(l.price_mutez) FROM live_listings l WHERE l.contract = c.contract) AS "floorMutez",
         (SELECT max(o.price_mutez) FROM live_offers o
            WHERE o.contract = c.contract AND o.kind = 'collection') AS "topOfferMutez",
         h.vol AS "vol1hMutez", h.sales AS "sales1h",
         d.vol7 AS "vol7dMutez", d.sales7 AS "sales7d", d.vol30 AS "vol30dMutez", d.sales30 AS "sales30d",
         d.floor7 AS "floor7dMutez", d.floor30 AS "floor30dMutez"
  FROM collections c
  LEFT JOIN collection_stats s ON s.slug = c.slug
  LEFT JOIN LATERAL (
    SELECT sum(a.price_mutez * a.amount) AS vol, count(*)::int AS sales FROM activity a
    WHERE a.contract = c.contract AND a.kind = 'sale' AND NOT a.excluded AND a.ts > now() - interval '1 hour'
  ) h ON true
  LEFT JOIN LATERAL (
    SELECT sum(x.vol_mutez) FILTER (WHERE x.day > utc.today - 7) AS vol7,
           sum(x.sales) FILTER (WHERE x.day > utc.today - 7)::int AS sales7,
           sum(x.vol_mutez) AS vol30, sum(x.sales)::int AS sales30,
           (array_agg(x.floor_mutez ORDER BY x.day) FILTER (WHERE x.day > utc.today - 8 AND x.floor_mutez IS NOT NULL))[1] AS floor7,
           (array_agg(x.floor_mutez ORDER BY x.day) FILTER (WHERE x.floor_mutez IS NOT NULL))[1] AS floor30
    FROM collection_stats_daily x, (SELECT (now() AT TIME ZONE 'utc')::date AS today) utc
    WHERE x.slug = c.slug AND x.day > utc.today - 30
  ) d ON true`;

const pctMove = (from: string | null, to: string | null) =>
  from == null || to == null || Number(from) === 0 ? 0 : +((Number(to) / Number(from) - 1) * 100).toFixed(1);

function toCollection(r: CollectionRow): Collection {
  const d = r.display;
  return {
    slug: r.slug,
    name: r.name,
    category: r.category,
    style: d.style,
    palette: d.palette,
    cover: d.cover,
    creator: r.creator,
    creatorAddr: r.creatorAddr,
    verified: r.verified,
    description: r.description,
    contract: r.contract,
    supply: r.supply,
    owners: r.owners ?? 0,
    floor: tez(r.floorMutez) ?? 0,
    floorChange: r.floorChangePct ?? 0,
    topOffer: tez(r.topOfferMutez) ?? 0,
    vol1d: tez(r.vol1dMutez) ?? 0,
    volTotal: tez(r.volTotalMutez) ?? 0,
    sales1d: r.sales1d ?? 0,
    listedPct: r.listedPct ?? 0,
    royalty: r.royaltyPct,
    spark: r.spark ?? [],
    periods: {
      // An hour is too short for a meaningful floor move.
      "1h": { vol: tez(r.vol1hMutez) ?? 0, sales: r.sales1h ?? 0, change: 0 },
      "1d": { vol: tez(r.vol1dMutez) ?? 0, sales: r.sales1d ?? 0, change: r.floorChangePct ?? 0 },
      "7d": { vol: tez(r.vol7dMutez) ?? 0, sales: r.sales7d ?? 0, change: pctMove(r.floor7dMutez, r.floorMutez) },
      "30d": { vol: tez(r.vol30dMutez) ?? 0, sales: r.sales30d ?? 0, change: pctMove(r.floor30dMutez, r.floorMutez) },
    },
    ...(d.badge ? { badge: d.badge } : {}),
    ...(d.estate ? { estate: d.estate } : {}),
    ...(d.game ? { game: d.game } : {}),
    traitSpec: d.traitSpec,
    itemNoun: d.itemNoun,
    onChain: r.indexed,
  };
}

export async function listCollections(
  db: Db,
  f: { category?: Collection["category"]; verified?: boolean; slugs?: string[] } = {},
): Promise<Collection[]> {
  const where: SQL[] = [sql`c.moderation <> 'hidden'`];
  if (f.category) where.push(sql`c.category = ${f.category}`);
  if (f.verified) where.push(sql`c.verified`);
  if (f.slugs?.length) where.push(sql`c.slug IN (${sql.join(f.slugs.map((s) => sql`${s}`), sql`, `)})`);
  const q = sql`${collectionSelect} WHERE ${sql.join(where, sql` AND `)}
    ORDER BY s.vol_1d_mutez DESC NULLS LAST, c.slug`;
  return rowsOf<CollectionRow>(await db.execute(q)).map(toCollection);
}

export async function getCollection(db: Db, slug: string): Promise<Collection | undefined> {
  const [row] = rowsOf<CollectionRow>(await db.execute(sql`${collectionSelect} WHERE c.slug = ${slug} AND c.moderation <> 'hidden'`));
  return row && toCollection(row);
}

/* ------------------------------------------------------------------ Items */

interface ItemRow {
  slug: string;
  contract: string;
  tokenId: string;
  name: string;
  seed: string;
  media: string;
  traits: TokenTrait[];
  rank: number;
  units: number | null;
  likes: number;
  lastSaleMutez: string | null;
  priceMutez: string | null;
  listingExpiresAt: string | Date | null;
  marketplace: string | null;
  listingId: string | null;
  seller: string | null;
  listingAmount: string | null;
  topOfferMutez: string | null;
  owner: string | null;
  supply: number;
  total?: number;
}

const itemView = sql`
  WITH item_view AS (
    SELECT c.slug, t.contract, t.token_id AS "tokenId", t.name, t.seed, t.media, t.traits, t.rank, t.units,
           t.likes, t.last_sale_mutez AS "lastSaleMutez", c.supply, c.category,
           best.price_mutez AS "priceMutez", best.expires_at AS "listingExpiresAt",
           best.marketplace, best.id AS "listingId", best.seller, best.amount AS "listingAmount",
           (SELECT max(o.price_mutez) FROM live_offers o
              WHERE o.contract = t.contract
                AND (o.token_id = t.token_id OR (o.kind = 'trait' AND o.token_ids @> to_jsonb(t.token_id))))
             AS "topOfferMutez",
           (SELECT h.owner FROM holdings h
              WHERE h.contract = t.contract AND h.token_id = t.token_id AND h.amount > 0
              ORDER BY h.amount DESC, h.owner LIMIT 1) AS owner
    FROM tokens t
    JOIN collections c ON c.contract = t.contract
    LEFT JOIN LATERAL (
      SELECT l.price_mutez, l.expires_at, l.marketplace, l.id, l.seller, l.amount FROM live_listings l
      WHERE l.contract = t.contract AND l.token_id = t.token_id
      ORDER BY l.price_mutez ASC LIMIT 1
    ) best ON true
    -- Leave out burned tokens, and tokens waiting for their drop.
    WHERE c.moderation <> 'hidden' AND t.moderation <> 'hidden'
      AND (NOT c.indexed OR EXISTS (SELECT 1 FROM holdings h WHERE h.contract = t.contract AND h.token_id = t.token_id AND h.amount > 0))
  )`;

function toItem(r: ItemRow, now = Date.now()): Item {
  const id = Number(r.tokenId);
  const expires = r.listingExpiresAt == null ? null : new Date(r.listingExpiresAt).getTime();
  return {
    key: `${r.slug}:${id}`,
    id,
    slug: r.slug,
    name: r.name,
    seed: Number(r.seed),
    photo: r.media,
    traits: r.traits,
    price: tez(r.priceMutez),
    lastSale: tez(r.lastSaleMutez),
    topOffer: tez(r.topOfferMutez),
    owner: r.owner ?? "",
    rank: r.rank,
    likes: r.likes,
    endsInH: expires == null ? 0 : Math.max(0, Math.ceil((expires - now) / 3_600_000)),
    ...(r.units == null ? {} : { units: r.units }),
    ...(r.marketplace == null
      ? {}
      : { listing: { marketplace: r.marketplace, id: Number(r.listingId), seller: r.seller!, amount: Number(r.listingAmount) } }),
  };
}

export type ItemSort = "low" | "high" | "rare" | "id" | "liked" | "rec";

export interface ItemFilter {
  /** Exact items, as "slug:id". */
  keys?: string[];
  slugs?: string[];
  category?: Collection["category"];
  owner?: string;
  creator?: string;
  listed?: boolean;
  minPrice?: number;
  maxPrice?: number;
  q?: string;
  /** Trait type -> accepted values. Values of one type are OR'd, types are AND'd. */
  traits?: Record<string, string[]>;
  sort?: ItemSort;
  limit?: number;
  offset?: number;
}

const ORDER: Record<ItemSort, SQL> = {
  low: sql`"priceMutez" ASC NULLS LAST, "tokenId"`,
  high: sql`"priceMutez" DESC NULLS LAST, "tokenId"`,
  rare: sql`rank::float / greatest(supply, 1) ASC, "tokenId"`,
  id: sql`"tokenId" ASC`,
  liked: sql`likes DESC, "tokenId"`,
  rec: sql`seed % 997, slug, "tokenId"`,
};

export async function listItems(db: Db, f: ItemFilter = {}): Promise<{ items: Item[]; total: number }> {
  const where: SQL[] = [];
  if (f.keys) where.push(f.keys.length ? sql`slug || ':' || "tokenId" IN (${sql.join(f.keys.map((k) => sql`${k}`), sql`, `)})` : sql`false`);
  if (f.slugs?.length) where.push(sql`slug IN (${sql.join(f.slugs.map((s) => sql`${s}`), sql`, `)})`);
  if (f.category) where.push(sql`category = ${f.category}`);
  if (f.creator) {
    where.push(sql`EXISTS (SELECT 1 FROM tokens c WHERE c.contract = item_view.contract AND c.token_id = item_view."tokenId"
      AND coalesce(c.creator, (SELECT x.creator_addr FROM collections x WHERE x.contract = c.contract)) = ${f.creator})`);
  }
  if (f.owner) {
    where.push(sql`EXISTS (SELECT 1 FROM holdings h WHERE h.contract = item_view.contract
      AND h.token_id = item_view."tokenId" AND h.owner = ${f.owner} AND h.amount > 0)`);
  }
  if (f.listed) where.push(sql`"priceMutez" IS NOT NULL`);
  if (f.minPrice != null) where.push(sql`"priceMutez" >= ${Math.round(f.minPrice * 1e6)}`);
  if (f.maxPrice != null) where.push(sql`"priceMutez" <= ${Math.round(f.maxPrice * 1e6)}`);
  if (f.q) where.push(sql`(name ILIKE ${likePattern(f.q)} OR "tokenId"::text = ${f.q})`);
  for (const [type, values] of Object.entries(f.traits ?? {})) {
    if (!values.length) continue;
    const anyOf = values.map((value) => sql`traits @> ${JSON.stringify([{ type, value }])}::jsonb`);
    where.push(sql`(${sql.join(anyOf, sql` OR `)})`);
  }
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const q = sql`${itemView}
    SELECT *, count(*) OVER ()::int AS total FROM item_view
    ${where.length ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``}
    ORDER BY ${ORDER[f.sort ?? "low"]}
    LIMIT ${limit} OFFSET ${Math.max(f.offset ?? 0, 0)}`;
  const rows = rowsOf<ItemRow>(await db.execute(q));
  const now = Date.now();
  return { items: rows.map((r) => toItem(r, now)), total: rows[0]?.total ?? 0 };
}

/** A few listed items from every collection, for the home page. */
export async function highlights(db: Db, per: number): Promise<Item[]> {
  const rows = rowsOf<ItemRow>(
    await db.execute(sql`${itemView}
      SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY slug ORDER BY seed % 997, "tokenId") AS n
                     FROM item_view WHERE "priceMutez" IS NOT NULL) x
      WHERE n <= ${per} ORDER BY slug, n`),
  );
  return rows.map((r) => toItem(r));
}

export async function getItem(db: Db, slug: string, id: number) {
  const [row] = rowsOf<ItemRow>(
    await db.execute(sql`${itemView} SELECT * FROM item_view WHERE slug = ${slug} AND "tokenId" = ${id}`),
  );
  if (!row) return undefined;
  const [listingRows, offerRows, history, holderRows, [token]] = await Promise.all([
    db.execute(sql`SELECT marketplace, id, seller, price_mutez AS "priceMutez", amount, expires_at AS "expiresAt"
      FROM live_listings WHERE contract = ${row.contract} AND token_id = ${id} ORDER BY price_mutez`),
    db.execute(sql`SELECT marketplace, id, bidder, kind, criteria, price_mutez AS "priceMutez", expires_at AS "expiresAt"
      FROM live_offers WHERE contract = ${row.contract}
        AND (token_id = ${id} OR kind = 'collection' OR (kind = 'trait' AND token_ids @> to_jsonb(${id}::bigint)))
      ORDER BY price_mutez DESC LIMIT 50`),
    db.execute(sql`SELECT ts, price_mutez AS "priceMutez" FROM activity
      WHERE contract = ${row.contract} AND token_id = ${id} AND kind = 'sale' AND NOT excluded ORDER BY ts`),
    db.execute(sql`SELECT owner, amount FROM holdings WHERE contract = ${row.contract} AND token_id = ${id} AND amount > 0
      ORDER BY amount DESC, owner LIMIT 50`),
    db.select().from(tokens).where(and(eq(tokens.contract, row.contract), eq(tokens.tokenId, id))),
  ]);
  type L = { marketplace: string; id: string; seller: string; priceMutez: string; amount: string; expiresAt: string | null };
  type O = { marketplace: string; id: string; bidder: string; kind: "item" | "collection" | "trait"; criteria: string | null; priceMutez: string; expiresAt: string | null };
  type H = { ts: string; priceMutez: string };
  return {
    item: toItem(row),
    contract: row.contract,
    token: {
      description: token.description,
      creator: token.creator,
      royaltyBps: token.royaltyBps,
      maxSupply: token.maxSupply,
      frozen: token.frozen,
      artifactUri: token.artifactUri,
      mime: token.mime,
    },
    holders: rowsOf<{ owner: string; amount: string }>(holderRows).map((h) => ({ owner: h.owner, amount: Number(h.amount) })),
    listings: rowsOf<L>(listingRows).map((l) => ({
      marketplace: l.marketplace,
      id: Number(l.id),
      seller: l.seller,
      price: tez(l.priceMutez)!,
      amount: Number(l.amount),
      expiresAt: l.expiresAt && new Date(l.expiresAt).toISOString(),
    })),
    offers: rowsOf<O>(offerRows).map((o) => ({
      marketplace: o.marketplace,
      id: Number(o.id),
      kind: o.kind,
      criteria: o.criteria,
      bidder: o.bidder,
      price: tez(o.priceMutez)!,
      expiresAt: o.expiresAt && new Date(o.expiresAt).toISOString(),
    })),
    priceHistory: rowsOf<H>(history).map((h) => ({ t: new Date(h.ts).toISOString(), price: tez(h.priceMutez)! })),
  };
}

/** Every trait value in a collection: how many tokens have it, how many are listed, and the cheapest. */
export async function collectionTraits(db: Db, slug: string) {
  type R = { type: string; value: string; count: number; listed: number; floor: string | null };
  const rows = rowsOf<R>(
    await db.execute(sql`${itemView}
      SELECT x->>'type' AS type, x->>'value' AS value, count(*)::int AS count,
             count("priceMutez")::int AS listed, min("priceMutez") AS floor
      FROM item_view, jsonb_array_elements(traits) x WHERE slug = ${slug}
      GROUP BY 1, 2 ORDER BY 1, count DESC, 2`),
  );
  return rows.map((r) => ({ ...r, floor: tez(r.floor) }));
}

/** Daily figures, oldest first, for charts. */
export async function collectionHistory(db: Db, slug: string, days: number) {
  type R = { day: string; floor: string | null; vol: string; sales: number; owners: number; listedPct: number };
  const rows = rowsOf<R>(
    await db.execute(sql`SELECT to_char(day, 'YYYY-MM-DD') AS day, floor_mutez AS floor, vol_mutez AS vol, sales, owners, listed_pct AS "listedPct"
      FROM collection_stats_daily WHERE slug = ${slug} AND day > (now() AT TIME ZONE 'utc')::date - ${days}::int ORDER BY day`),
  );
  return rows.map((r) => ({ ...r, floor: tez(r.floor), vol: tez(r.vol)! }));
}

/* --------------------------------------------------------------- Activity */

export async function listActivity(
  db: Db,
  f: { slug?: string; kinds?: Activity["kind"][]; address?: string; contract?: string; tokenId?: number; limit?: number; before?: number; after?: number } = {},
): Promise<{ activity: Activity[]; nextBefore: number | null }> {
  const where: SQL[] = [sql`c.moderation <> 'hidden' AND t.moderation IS DISTINCT FROM 'hidden'`];
  if (f.slug) where.push(sql`c.slug = ${f.slug}`);
  if (f.kinds?.length) where.push(sql`a.kind IN (${sql.join(f.kinds.map((k) => sql`${k}`), sql`, `)})`);
  if (f.address) where.push(sql`(a.from_addr = ${f.address} OR a.to_addr = ${f.address})`);
  if (f.contract) where.push(sql`a.contract = ${f.contract}`);
  if (f.tokenId != null) where.push(sql`a.token_id = ${f.tokenId}`);
  if (f.before) where.push(sql`a.id < ${f.before}`);
  if (f.after != null) where.push(sql`a.id > ${f.after}`);
  const limit = Math.min(Math.max(f.limit ?? 30, 1), 100);
  type R = { id: string; kind: Activity["kind"]; slug: string; tokenId: string; priceMutez: string | null; fromAddr: string; toAddr: string; ts: string; amount: number; excluded: boolean; name: string | null; media: string | null; seed: string | null; hint: string | null };
  const rows = rowsOf<R>(
    await db.execute(sql`
      SELECT a.id, a.kind, c.slug, a.token_id AS "tokenId", a.price_mutez AS "priceMutez",
             a.from_addr AS "fromAddr", a.to_addr AS "toAddr", a.ts, a.amount, a.excluded,
             t.name, t.media, t.seed, t.traits->0->>'value' AS hint
      FROM activity a JOIN collections c ON c.contract = a.contract
      LEFT JOIN tokens t ON t.contract = a.contract AND t.token_id = a.token_id
      WHERE ${sql.join(where, sql` AND `)}
      ORDER BY a.ts DESC, a.id DESC LIMIT ${limit}`),
  );
  const now = Date.now();
  return {
    activity: rows.map((r) => ({
      id: Number(r.id),
      ts: new Date(r.ts).toISOString(),
      amount: r.amount,
      item: { name: r.name ?? `#${r.tokenId}`, photo: r.media ?? "", seed: Number(r.seed ?? 0), ...(r.hint ? { hint: r.hint } : {}) },
      kind: r.kind,
      slug: r.slug,
      itemId: Number(r.tokenId),
      price: tez(r.priceMutez),
      from: r.fromAddr,
      to: r.toAddr,
      ...(r.excluded ? { excluded: true as const } : {}),
      agoMin: Math.max(0, Math.floor((now - new Date(r.ts).getTime()) / 60_000)),
    })),
    nextBefore: rows.length === limit ? Number(rows.at(-1)!.id) : null,
  };
}

/* ------------------------------------------------------------------ Drops */

export async function listDrops(db: Db): Promise<Drop[]> {
  type R = {
    slug: string; name: string; creator: string; category: Drop["category"]; priceMutez: string; supply: number;
    minted: number; perWallet: number; startsAt: string; media: string; blurb: string;
    display: { style: Drop["style"]; palette: string[] };
    contract: string | null; tokenId: string | null; dropsContract: string | null; dropId: string | null; endsAt: string | null; collection: string | null; guarded: boolean;
  };
  const rows = rowsOf<R>(
    await db.execute(sql`SELECT slug, name, creator, category, price_mutez AS "priceMutez", supply, minted,
      per_wallet AS "perWallet", starts_at AS "startsAt", ends_at AS "endsAt", media, blurb, display, contract,
      token_id AS "tokenId", drops_contract AS "dropsContract", drop_id AS "dropId", guard IS NOT NULL AS guarded,
      (SELECT c.slug FROM collections c WHERE c.contract = drops.contract) AS collection
      FROM drops WHERE active AND NOT EXISTS (SELECT 1 FROM collections c WHERE c.contract = drops.contract AND c.moderation <> 'ok') AND (ends_at IS NULL OR ends_at > now()) ORDER BY starts_at`),
  );
  const now = Date.now();
  return rows.map((d) => ({
    slug: d.slug,
    name: d.name,
    creator: d.creator,
    category: d.category,
    style: d.display.style,
    palette: d.display.palette,
    price: tez(d.priceMutez)!,
    supply: d.supply,
    minted: d.minted,
    startsInSec: Math.round((new Date(d.startsAt).getTime() - now) / 1000),
    photo: d.media,
    blurb: d.blurb,
    perWallet: d.perWallet,
    ...(d.endsAt ? { endsInSec: Math.round((new Date(d.endsAt).getTime() - now) / 1000) } : {}),
    ...(d.dropsContract ? { sale: { contract: d.dropsContract, dropId: Number(d.dropId), token: d.contract!, tokenId: Number(d.tokenId), collection: d.collection, guarded: d.guarded } } : {}),
  }));
}

/* ----------------------------------------------------------------- Offers */

/** Open offers an account made, or could accept: bids on tokens it holds. */
export async function accountOffers(db: Db, address: string, side: "made" | "received") {
  type R = { marketplace: string; id: string; kind: "item" | "collection" | "trait"; criteria: string | null; bidder: string; priceMutez: string; expiresAt: string | null; slug: string; tokenId: string | null };
  const rows = rowsOf<R>(
    side === "made"
      ? await db.execute(sql`SELECT o.marketplace, o.id, o.kind, o.criteria, o.bidder, o.price_mutez AS "priceMutez", o.expires_at AS "expiresAt",
            c.slug, o.token_id AS "tokenId"
          FROM offers o JOIN collections c ON c.contract = o.contract
          WHERE o.bidder = ${address} AND o.status = 'active' ORDER BY o.created_at DESC LIMIT 200`)
      : // One row per token held: its best offer.
        await db.execute(sql`SELECT * FROM (
            SELECT DISTINCT ON (h.contract, h.token_id) o.marketplace, o.id, o.kind, o.criteria, o.bidder, o.price_mutez AS "priceMutez",
              o.expires_at AS "expiresAt", c.slug, h.token_id AS "tokenId"
            FROM holdings h JOIN collections c ON c.contract = h.contract
            JOIN live_offers o ON o.contract = h.contract AND o.bidder <> h.owner
              AND (o.token_id = h.token_id OR o.kind = 'collection' OR (o.kind = 'trait' AND o.token_ids @> to_jsonb(h.token_id)))
            WHERE h.owner = ${address} AND h.amount > 0 ORDER BY h.contract, h.token_id, o.price_mutez DESC) x
          ORDER BY "priceMutez" DESC LIMIT 200`),
  );
  return rows.map((o) => ({
    marketplace: o.marketplace,
    id: Number(o.id),
    kind: o.kind,
    criteria: o.criteria,
    bidder: o.bidder,
    price: tez(o.priceMutez)!,
    expiresAt: o.expiresAt && new Date(o.expiresAt).toISOString(),
    slug: o.slug,
    itemKey: o.tokenId == null ? null : `${o.slug}:${o.tokenId}`,
  }));
}

/** Ids of the tokens that match a trait filter, for a trait offer. */
export async function tokenIdsWithTraits(db: Db, slug: string, traits: Record<string, string[]>) {
  const { items, total } = await listItems(db, { slugs: [slug], traits, limit: 200, sort: "id" });
  const ids = items.map((i) => i.id);
  while (ids.length < Math.min(total, 500)) {
    const page = await listItems(db, { slugs: [slug], traits, limit: 200, sort: "id", offset: ids.length });
    if (!page.items.length) break;
    ids.push(...page.items.map((i) => i.id));
  }
  return { ids: ids.slice(0, 500), total };
}

/* ----------------------------------------------------------------- Search */

/**
 * Typo-tolerant search (pg_trgm): a match is a substring hit, or a word close
 * enough to the query. Exact hits come first.
 */
export async function search(db: Db, q: string) {
  const like = likePattern(q);
  const score = (expr: SQL) => sql`(CASE WHEN ${expr} ILIKE ${like} THEN 1 ELSE 0 END + word_similarity(${q}, ${expr}))`;
  const CLOSE = 0.42;
  const colText = sql`(c.name || ' ' || c.creator || ' ' || coalesce(c.display->'estate'->>'location', ''))`;
  const tokText = sql`(t.name || ' ' || coalesce((SELECT string_agg(x->>'value', ' ') FROM jsonb_array_elements(t.traits) x), ''))`;
  const [cols, toks, creators] = await Promise.all([
    db.execute(sql`SELECT slug FROM (SELECT c.slug, c.verified, ${score(colText)} AS score FROM collections c WHERE c.moderation <> 'hidden') x
      WHERE score >= ${CLOSE} ORDER BY score DESC, verified DESC, slug LIMIT 5`),
    db.execute(sql`SELECT slug || ':' || token_id AS key FROM (
        SELECT c.slug, t.token_id, t.seed, ${score(tokText)} + (CASE WHEN t.token_id::text = ${q.replace(/^#/, "")} THEN 2 ELSE 0 END) AS score
        FROM tokens t JOIN collections c ON c.contract = t.contract
        WHERE c.moderation <> 'hidden' AND t.moderation <> 'hidden') x
      WHERE score >= ${CLOSE + 0.15} ORDER BY score DESC, seed % 997 LIMIT 8`),
    db.execute(sql`SELECT name, address FROM (
        SELECT DISTINCT creator AS name, creator_addr AS address, ${score(sql`creator`)} AS score FROM collections WHERE moderation <> 'hidden') x
      WHERE score >= ${CLOSE} OR address = ${q} ORDER BY score DESC, name LIMIT 5`),
  ]);
  const order = rowsOf<{ slug: string }>(cols).map((r) => r.slug);
  const keys = rowsOf<{ key: string }>(toks).map((r) => r.key);
  const [collections, { items }] = await Promise.all([
    order.length ? listCollections(db, { slugs: order }) : [],
    listItems(db, { keys, limit: 8 }),
  ]);
  return {
    collections: collections.sort((a, b) => order.indexOf(a.slug) - order.indexOf(b.slug)),
    items: items.sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key)),
    creators: rowsOf<{ name: string; address: string }>(creators),
  };
}
