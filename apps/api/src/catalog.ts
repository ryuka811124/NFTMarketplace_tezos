// Read queries for the catalogue. Each returns the exact shapes the front end
// already uses (Collection, Item, Activity, Drop from @terrastra/shared), so a
// page can switch from mock data to the API one function at a time.

import { sql, type SQL } from "drizzle-orm";
import type { Activity, Collection, Drop, Item } from "@terrastra/shared";
import { rowsOf, type Db } from "./db/client";
import type { CollectionDisplay, TokenTrait } from "./db/schema";

const tez = (mutez: number | string | null | undefined) => (mutez == null ? null : Number(mutez) / 1_000_000);
/** Open listings and offers: active and not expired. */
const active = (alias?: string) => {
  const a = alias ? `${alias}.` : "";
  return sql.raw(`${a}status = 'active' AND (${a}expires_at IS NULL OR ${a}expires_at > now())`);
};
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
  floorChangePct: number | null;
  vol1dMutez: string | null;
  volTotalMutez: string | null;
  sales1d: number | null;
  owners: number | null;
  listedPct: number | null;
  spark: number[] | null;
  floorMutez: string | null;
  topOfferMutez: string | null;
}

const collectionSelect = sql`
  SELECT c.slug, c.contract, c.name, c.category, c.creator, c.creator_addr AS "creatorAddr", c.verified,
         c.description, c.supply, c.royalty_pct AS "royaltyPct", c.display,
         s.floor_change_pct AS "floorChangePct", s.vol_1d_mutez AS "vol1dMutez", s.vol_total_mutez AS "volTotalMutez",
         s.sales_1d AS "sales1d", s.owners, s.listed_pct AS "listedPct", s.spark,
         (SELECT min(l.price_mutez) FROM listings l WHERE l.contract = c.contract AND ${active("l")}) AS "floorMutez",
         (SELECT max(o.price_mutez) FROM offers o
            WHERE o.contract = c.contract AND o.kind = 'collection' AND ${active("o")}) AS "topOfferMutez"
  FROM collections c LEFT JOIN collection_stats s ON s.slug = c.slug`;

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
    ...(d.badge ? { badge: d.badge } : {}),
    ...(d.estate ? { estate: d.estate } : {}),
    ...(d.game ? { game: d.game } : {}),
    traitSpec: d.traitSpec,
    itemNoun: d.itemNoun,
  };
}

export async function listCollections(
  db: Db,
  f: { category?: Collection["category"]; verified?: boolean; slugs?: string[] } = {},
): Promise<Collection[]> {
  const where: SQL[] = [];
  if (f.category) where.push(sql`c.category = ${f.category}`);
  if (f.verified) where.push(sql`c.verified`);
  if (f.slugs?.length) where.push(sql`c.slug IN (${sql.join(f.slugs.map((s) => sql`${s}`), sql`, `)})`);
  const q = sql`${collectionSelect} ${where.length ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``}
    ORDER BY s.vol_1d_mutez DESC NULLS LAST, c.slug`;
  return rowsOf<CollectionRow>(await db.execute(q)).map(toCollection);
}

export async function getCollection(db: Db, slug: string): Promise<Collection | undefined> {
  const [row] = rowsOf<CollectionRow>(await db.execute(sql`${collectionSelect} WHERE c.slug = ${slug}`));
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
           (SELECT max(o.price_mutez) FROM offers o
              WHERE o.contract = t.contract AND o.token_id = t.token_id AND o.kind = 'item' AND ${active("o")})
             AS "topOfferMutez",
           (SELECT h.owner FROM holdings h
              WHERE h.contract = t.contract AND h.token_id = t.token_id AND h.amount > 0
              ORDER BY h.amount DESC, h.owner LIMIT 1) AS owner
    FROM tokens t
    JOIN collections c ON c.contract = t.contract
    LEFT JOIN LATERAL (
      SELECT l.price_mutez, l.expires_at FROM listings l
      WHERE l.contract = t.contract AND l.token_id = t.token_id AND ${active("l")}
      ORDER BY l.price_mutez ASC LIMIT 1
    ) best ON true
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
  };
}

export type ItemSort = "low" | "high" | "rare" | "id" | "liked" | "rec";

export interface ItemFilter {
  slugs?: string[];
  category?: Collection["category"];
  owner?: string;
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
  if (f.slugs?.length) where.push(sql`slug IN (${sql.join(f.slugs.map((s) => sql`${s}`), sql`, `)})`);
  if (f.category) where.push(sql`category = ${f.category}`);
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

export async function getItem(db: Db, slug: string, id: number) {
  const [row] = rowsOf<ItemRow>(
    await db.execute(sql`${itemView} SELECT * FROM item_view WHERE slug = ${slug} AND "tokenId" = ${id}`),
  );
  if (!row) return undefined;
  const [listingRows, offerRows, history] = await Promise.all([
    db.execute(sql`SELECT id, seller, price_mutez AS "priceMutez", amount, expires_at AS "expiresAt"
      FROM listings WHERE contract = ${row.contract} AND token_id = ${id} AND ${active()} ORDER BY price_mutez`),
    db.execute(sql`SELECT id, bidder, price_mutez AS "priceMutez", expires_at AS "expiresAt"
      FROM offers WHERE contract = ${row.contract} AND token_id = ${id} AND kind = 'item' AND ${active()}
      ORDER BY price_mutez DESC`),
    db.execute(sql`SELECT ts, price_mutez AS "priceMutez" FROM activity
      WHERE contract = ${row.contract} AND token_id = ${id} AND kind = 'sale' ORDER BY ts`),
  ]);
  type L = { id: string; seller: string; priceMutez: string; amount: string; expiresAt: string | null };
  type O = { id: string; bidder: string; priceMutez: string; expiresAt: string | null };
  type H = { ts: string; priceMutez: string };
  return {
    item: toItem(row),
    contract: row.contract,
    listings: rowsOf<L>(listingRows).map((l) => ({
      id: Number(l.id),
      seller: l.seller,
      price: tez(l.priceMutez)!,
      amount: Number(l.amount),
      expiresAt: l.expiresAt && new Date(l.expiresAt).toISOString(),
    })),
    offers: rowsOf<O>(offerRows).map((o) => ({
      id: Number(o.id),
      bidder: o.bidder,
      price: tez(o.priceMutez)!,
      expiresAt: o.expiresAt && new Date(o.expiresAt).toISOString(),
    })),
    priceHistory: rowsOf<H>(history).map((h) => ({ t: new Date(h.ts).toISOString(), price: tez(h.priceMutez)! })),
  };
}

/* --------------------------------------------------------------- Activity */

export async function listActivity(
  db: Db,
  f: { slug?: string; kind?: Activity["kind"]; address?: string; contract?: string; tokenId?: number; limit?: number; before?: number } = {},
): Promise<{ activity: Activity[]; nextBefore: number | null }> {
  const where: SQL[] = [];
  if (f.slug) where.push(sql`c.slug = ${f.slug}`);
  if (f.kind) where.push(sql`a.kind = ${f.kind}`);
  if (f.address) where.push(sql`(a.from_addr = ${f.address} OR a.to_addr = ${f.address})`);
  if (f.contract) where.push(sql`a.contract = ${f.contract}`);
  if (f.tokenId != null) where.push(sql`a.token_id = ${f.tokenId}`);
  if (f.before) where.push(sql`a.id < ${f.before}`);
  const limit = Math.min(Math.max(f.limit ?? 30, 1), 100);
  type R = { id: string; kind: Activity["kind"]; slug: string; tokenId: string; priceMutez: string | null; fromAddr: string; toAddr: string; ts: string };
  const rows = rowsOf<R>(
    await db.execute(sql`
      SELECT a.id, a.kind, c.slug, a.token_id AS "tokenId", a.price_mutez AS "priceMutez",
             a.from_addr AS "fromAddr", a.to_addr AS "toAddr", a.ts
      FROM activity a JOIN collections c ON c.contract = a.contract
      ${where.length ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``}
      ORDER BY a.ts DESC, a.id DESC LIMIT ${limit}`),
  );
  const now = Date.now();
  return {
    activity: rows.map((r) => ({
      kind: r.kind,
      slug: r.slug,
      itemId: Number(r.tokenId),
      price: tez(r.priceMutez),
      from: r.fromAddr,
      to: r.toAddr,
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
  };
  const rows = rowsOf<R>(
    await db.execute(sql`SELECT slug, name, creator, category, price_mutez AS "priceMutez", supply, minted,
      per_wallet AS "perWallet", starts_at AS "startsAt", media, blurb, display FROM drops ORDER BY starts_at`),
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
  }));
}

/* ----------------------------------------------------------------- Search */

export async function search(db: Db, q: string) {
  const like = likePattern(q);
  const [cols, { items }, creators] = await Promise.all([
    db.execute(sql`SELECT slug FROM collections WHERE name ILIKE ${like} OR creator ILIKE ${like} ORDER BY verified DESC, name LIMIT 5`),
    listItems(db, { q, sort: "rec", limit: 8 }),
    db.execute(sql`SELECT DISTINCT creator AS name, creator_addr AS address FROM collections
      WHERE creator ILIKE ${like} OR creator_addr = ${q} ORDER BY creator LIMIT 5`),
  ]);
  const slugs = rowsOf<{ slug: string }>(cols).map((r) => r.slug);
  return {
    collections: slugs.length ? await listCollections(db, { slugs }) : [],
    items,
    creators: rowsOf<{ name: string; address: string }>(creators),
  };
}
