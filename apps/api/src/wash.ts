// Finds sales that look staged to inflate volume. Such sales stay visible, but
// do not count towards volume, sales figures or rankings. A price far above the
// floor is only a hint (rare items sell high), so it is shown to admins and
// changes nothing by itself.

import { sql } from "drizzle-orm";
import { rowsOf, type Db } from "./db/client";
import { walletFacts, type WalletFacts } from "./indexer/tzkt";

/** An item coming back to its seller within this many days. */
const ROUND_TRIP_DAYS = 30;
/** Sales between the same two wallets, in both directions, in one collection. */
const PAIR_SALES = 4;
const FAR_ABOVE_FLOOR = 20;

/** Check recent sales of indexed collections. Returns how many were flagged. */
export async function findWashTrades(db: Db): Promise<number> {
  const changed = rowsOf<{ contract: string; day: string }>(
    await db.execute(sql`
      WITH s AS (
        SELECT a.id, a.contract, c.slug, a.token_id, a.from_addr AS f, a.to_addr AS t, a.ts, a.price_mutez AS price
        FROM activity a JOIN collections c ON c.contract = a.contract
        WHERE c.indexed AND a.kind = 'sale' AND a.ts > now() - interval '60 days'
      ), hits(id, flag, excluded) AS (
        SELECT id, 'self_trade', true FROM s WHERE f = t
        UNION ALL
        SELECT unnest(ARRAY[x.id, y.id]), 'round_trip', true
        FROM s x JOIN s y ON y.contract = x.contract AND y.token_id = x.token_id AND y.f = x.t AND y.t = x.f
          AND y.id > x.id AND y.ts <= x.ts + ${ROUND_TRIP_DAYS} * interval '1 day'
        UNION ALL
        SELECT unnest(ARRAY[x.id, y.id, z.id]), 'round_trip', true
        FROM s x JOIN s y ON y.contract = x.contract AND y.token_id = x.token_id AND y.f = x.t AND y.id > x.id
          JOIN s z ON z.contract = x.contract AND z.token_id = x.token_id AND z.f = y.t AND z.t = x.f AND z.id > y.id
            AND z.ts <= x.ts + ${ROUND_TRIP_DAYS} * interval '1 day'
        UNION ALL
        SELECT s.id, 'same_wallets', true FROM s JOIN (
          SELECT contract, least(f, t) AS a, greatest(f, t) AS b FROM s GROUP BY 1, 2, 3
          HAVING count(*) >= ${PAIR_SALES} AND count(DISTINCT f) = 2
        ) p ON p.contract = s.contract AND p.a = least(s.f, s.t) AND p.b = greatest(s.f, s.t)
        UNION ALL
        SELECT s.id, 'same_funder', true FROM s JOIN wallets wf ON wf.address = s.f JOIN wallets wt ON wt.address = s.t
        WHERE wf.funder = s.t OR wt.funder = s.f OR (wf.funder = wt.funder AND NOT wf.funder_shared)
        UNION ALL
        SELECT s.id, 'far_above_floor', false FROM s JOIN collection_stats_daily d ON d.slug = s.slug AND d.day = (s.ts AT TIME ZONE 'utc')::date
        WHERE d.floor_mutez > 0 AND s.price > ${FAR_ABOVE_FLOOR} * d.floor_mutez
      ), best AS (SELECT DISTINCT ON (id) id, flag, excluded FROM hits ORDER BY id, excluded DESC, flag)
      UPDATE activity a SET flag = best.flag, excluded = best.excluded FROM best
      WHERE a.id = best.id AND a.reviewed_by IS NULL AND (a.flag IS NULL OR (best.excluded AND NOT a.excluded))
      RETURNING a.contract, to_char(a.ts AT TIME ZONE 'utc', 'YYYY-MM-DD') AS day`),
  );
  await recountDays(db, changed);
  return changed.length;
}

/** Correct the daily volume of days whose sales were flagged or cleared. */
export async function recountDays(db: Db, days: { contract: string; day: string }[]) {
  const unique = new Map(days.map((d) => [`${d.contract} ${d.day}`, d]));
  for (const { contract, day } of unique.values()) {
    await db.execute(sql`
      UPDATE collection_stats_daily d SET vol_mutez = x.vol, sales = x.sales
      FROM (SELECT coalesce(sum(price_mutez * amount), 0) AS vol, count(*)::int AS sales FROM activity
            WHERE contract = ${contract} AND kind = 'sale' AND NOT excluded AND (ts AT TIME ZONE 'utc')::date = ${day}::date) x
      WHERE d.day = ${day}::date AND d.slug = (SELECT slug FROM collections WHERE contract = ${contract} AND indexed)`);
  }
}

/** Look up the beginnings of wallets that traded and are not known yet. */
export async function learnWallets(db: Db, tzktUrl: string, limit = 20, lookup: (address: string) => Promise<WalletFacts> = (a) => walletFacts(tzktUrl, a)) {
  const rows = rowsOf<{ address: string }>(
    await db.execute(sql`
      SELECT DISTINCT x.address FROM (
        SELECT unnest(ARRAY[a.from_addr, a.to_addr]) AS address FROM activity a JOIN collections c ON c.contract = a.contract
        WHERE c.indexed AND a.kind = 'sale'
        UNION SELECT t.creator FROM tokens t JOIN collections c ON c.contract = t.contract WHERE c.indexed
      ) x WHERE x.address ~ '^tz[1-4]' AND NOT EXISTS (SELECT 1 FROM wallets w WHERE w.address = x.address) LIMIT ${limit}`),
  );
  for (const { address } of rows) {
    const w = await lookup(address);
    await db.execute(sql`INSERT INTO wallets (address, first_seen, funder, funder_shared) VALUES (${address}, ${w.firstSeen}, ${w.funder}, ${w.funderShared}) ON CONFLICT (address) DO NOTHING`);
  }
  return rows.length;
}
