// What an artist made and earned, and the chain of owners of one item.

import { eq, sql } from "drizzle-orm";
import { rowsOf, type Db } from "./db/client";
import { collections, profiles, tokens } from "./db/schema";

/** Works count for the creator named on the token, or for the collection's creator if none is. */
const BY = (address: string) => sql`coalesce(t.creator, c.creator_addr) = ${address}`;

export async function artistFigures(db: Db, address: string) {
  const [works, sales, years, [profile]] = await Promise.all([
    db
      .execute(
        sql`SELECT count(*)::int AS works, count(DISTINCT t.contract)::int AS collections, coalesce(bool_or(NOT c.indexed), false) AS demo,
              (SELECT count(DISTINCT h.owner)::int FROM holdings h JOIN tokens t ON t.contract = h.contract AND t.token_id = h.token_id JOIN collections c ON c.contract = t.contract
                WHERE ${BY(address)} AND h.amount > 0 AND h.owner <> ${address}) AS collectors
            FROM tokens t JOIN collections c ON c.contract = t.contract WHERE ${BY(address)} AND c.moderation <> 'hidden' AND t.moderation <> 'hidden'`,
      )
      .then((r) => rowsOf<{ works: number; collections: number; collectors: number; demo: boolean }>(r)),
    // On its own sale an artist gets the price, not a royalty.
    db
      .execute(
        sql`SELECT count(*)::int AS sales, coalesce(sum(a.price_mutez * a.amount) FILTER (WHERE a.from_addr = ${address}), 0) AS first,
              coalesce(sum(a.price_mutez * a.amount * coalesce(t.royalty_bps, c.royalty_pct * 100) / 10000) FILTER (WHERE a.from_addr <> ${address}), 0) AS royalties,
              coalesce(sum(a.price_mutez * a.amount * coalesce(t.royalty_bps, c.royalty_pct * 100) / 10000 * a.xtz_usd) FILTER (WHERE a.from_addr <> ${address}), 0) AS usd,
              max(a.price_mutez) AS best
            FROM activity a JOIN tokens t ON t.contract = a.contract AND t.token_id = a.token_id JOIN collections c ON c.contract = a.contract
            WHERE a.kind = 'sale' AND NOT a.excluded AND ${BY(address)}`,
      )
      .then((r) => rowsOf<{ sales: number; first: string; royalties: string; usd: string; best: string | null }>(r)),
    db
      .execute(
        sql`SELECT to_char(a.ts AT TIME ZONE 'utc', 'YYYY-MM') AS month, sum(a.price_mutez * a.amount * coalesce(t.royalty_bps, c.royalty_pct * 100) / 10000) AS royalties
            FROM activity a JOIN tokens t ON t.contract = a.contract AND t.token_id = a.token_id JOIN collections c ON c.contract = a.contract
            WHERE a.kind = 'sale' AND NOT a.excluded AND a.from_addr <> ${address} AND a.ts > now() - interval '12 months' AND ${BY(address)} GROUP BY 1 ORDER BY 1`,
      )
      .then((r) => rowsOf<{ month: string; royalties: string }>(r)),
    db.select().from(profiles).where(eq(profiles.address, address)),
  ]);
  const tez = (m: string | null) => Math.round(Number(m ?? 0)) / 1e6;
  return {
    ...works[0],
    sales: sales[0].sales,
    /** Sold by the artist. */
    firstSales: tez(sales[0].first),
    /** Creator earnings on later sales here. */
    royalties: tez(sales[0].royalties),
    royaltiesUsd: +(Number(sales[0].usd) / 1e6).toFixed(2),
    highestSale: sales[0].best == null ? null : tez(sales[0].best),
    byMonth: years.map((y) => ({ month: y.month, royalties: tez(y.royalties) })),
    exhibitions: profile?.exhibitions ?? [],
  };
}

/** Every time an item was made or changed hands, oldest first. */
export async function provenance(db: Db, slug: string, tokenId: number) {
  const [row] = await db
    .select({ c: collections, t: tokens })
    .from(tokens)
    .innerJoin(collections, eq(collections.contract, tokens.contract))
    .where(sql`${collections.slug} = ${slug} AND ${tokens.tokenId} = ${tokenId}`);
  if (!row) return null;
  type R = { kind: "mint" | "sale" | "transfer"; at: string; from: string; to: string; price: string | null; amount: number; op: string };
  const steps = rowsOf<R>(
    await db.execute(
      sql`SELECT kind, ts AS at, from_addr AS "from", to_addr AS "to", price_mutez AS price, amount, op_hash AS op FROM activity
          WHERE contract = ${row.c.contract} AND token_id = ${tokenId} AND kind IN ('mint', 'sale', 'transfer') ORDER BY ts DESC, id DESC LIMIT 200`,
    ),
  ).reverse();
  return {
    creator: row.t.creator ?? row.c.creatorAddr,
    creatorName: row.t.creator ? null : row.c.creator,
    editions: row.t.maxSupply ?? 1,
    frozen: row.t.frozen,
    demo: !row.c.indexed,
    steps: steps.map((s) => ({ ...s, at: new Date(s.at).toISOString(), price: s.price == null ? null : Number(s.price) / 1e6, op: row.c.indexed ? s.op : null })),
  };
}
