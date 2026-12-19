// Holder figures for collections, and the portfolio of an account.

import { sql } from "drizzle-orm";
import { rowsOf, type Db } from "./db/client";
import { ledger, type LedgerEvent } from "./ledger";
import { currentRate } from "./rates";

const DAY = 86_400_000;

/* ------------------------------------------------------------ Collections */

const BANDS: [string, number, number][] = [["1", 1, 1], ["2 to 5", 2, 5], ["6 to 10", 6, 10], ["11 to 25", 11, 25], ["26 or more", 26, Infinity]];

/** Who holds a collection. Contracts such as a vault count as one holder. */
export async function holderStats(db: Db, slug: string) {
  const rows = rowsOf<{ owner: string; units: string }>(
    await db.execute(sql`
      SELECT h.owner, sum(h.amount) AS units FROM holdings h JOIN collections c ON c.contract = h.contract
      WHERE c.slug = ${slug} AND h.amount > 0 GROUP BY h.owner ORDER BY units DESC, h.owner`),
  ).map((r) => ({ owner: r.owner, units: Number(r.units) }));
  const total = rows.reduce((a, r) => a + r.units, 0);
  const share = (n: number) => (total ? +((n / total) * 100).toFixed(1) : 0);
  return {
    holders: rows.length,
    units: total,
    bands: BANDS.map(([label, lo, hi]) => ({ label, holders: rows.filter((r) => r.units >= lo && r.units <= hi).length })),
    top10Pct: share(rows.slice(0, 10).reduce((a, r) => a + r.units, 0)),
    top: rows.slice(0, 10).map((r) => ({ ...r, pct: share(r.units) })),
  };
}

/** Single sales, for a price chart. The newest 500 of the period. */
export async function salePoints(db: Db, slug: string, days: number) {
  return rowsOf<{ ts: string; price: string; tokenId: string; name: string | null }>(
    await db.execute(sql`
      SELECT a.ts, a.price_mutez AS price, a.token_id AS "tokenId", t.name
      FROM activity a JOIN collections c ON c.contract = a.contract LEFT JOIN tokens t ON t.contract = a.contract AND t.token_id = a.token_id
      WHERE c.slug = ${slug} AND a.kind = 'sale' AND a.price_mutez IS NOT NULL AND a.ts > now() - ${days} * interval '1 day'
      ORDER BY a.ts DESC LIMIT 500`),
  )
    .map((r) => ({ at: new Date(r.ts).toISOString(), price: Number(r.price) / 1e6, id: Number(r.tokenId), name: r.name ?? `#${r.tokenId}` }))
    .reverse();
}

/* --------------------------------------------------------------- Accounts */

interface Named extends LedgerEvent {
  slug: string;
  collection: string;
  tokenId: number;
  name: string;
  op: string;
}

/** An account's purchases, sales, mints and transfers, oldest first. */
async function history(db: Db, address: string, feeBps: number): Promise<Named[]> {
  type R = { id: string; ts: string; kind: Named["kind"]; contract: string; slug: string; collection: string; tokenId: string; name: string | null; from: string; to: string; amount: number; price: string | null; xtzUsd: number | null; royalty: number; op: string };
  const rows = rowsOf<R>(
    await db.execute(sql`
      SELECT a.id, a.ts, a.kind, a.contract, c.slug, c.name AS collection, a.token_id AS "tokenId", t.name, a.from_addr AS "from", a.to_addr AS "to",
             a.amount, a.price_mutez AS price, a.op_hash AS op,
             coalesce(a.xtz_usd, (SELECT r.usd FROM xtz_usd_rates r WHERE r.ts <= a.ts AND r.ts > a.ts - interval '1 day' ORDER BY r.ts DESC LIMIT 1)) AS "xtzUsd",
             coalesce(t.royalty_bps, c.royalty_pct * 100) AS royalty
      FROM activity a JOIN collections c ON c.contract = a.contract LEFT JOIN tokens t ON t.contract = a.contract AND t.token_id = a.token_id
      WHERE a.kind IN ('sale', 'mint', 'transfer') AND (a.from_addr = ${address} OR a.to_addr = ${address})
      ORDER BY a.ts, a.id`),
  );
  return rows.map((r) => ({
    id: Number(r.id),
    ts: new Date(r.ts),
    kind: r.kind,
    item: `${r.contract}:${r.tokenId}`,
    slug: r.slug,
    collection: r.collection,
    tokenId: Number(r.tokenId),
    name: r.name ?? `#${r.tokenId}`,
    from: r.from,
    to: r.to,
    amount: r.amount,
    priceMutez: r.price == null ? null : Number(r.price),
    xtzUsd: r.xtzUsd,
    costBps: feeBps + Number(r.royalty),
    op: r.op,
  }));
}

const rentRows = async (db: Db, address: string) =>
  rowsOf<{ amount: string; at: string; period: string; collection: string; slug: string; xtzUsd: number | null }>(
    await db.execute(sql`
      SELECT s.amount_mutez AS amount, s.claimed_at AS at, d.period, c.name AS collection, c.slug,
             coalesce((SELECT r.usd FROM xtz_usd_rates r WHERE r.ts <= s.claimed_at AND r.ts > s.claimed_at - interval '1 day' ORDER BY r.ts DESC LIMIT 1), d.xtz_usd) AS "xtzUsd"
      FROM rent_shares s JOIN rent_distributions d ON d.rent_contract = s.rent_contract AND d.id = s.distribution_id
      JOIN collections c ON c.contract = d.contract
      WHERE s.holder = ${address} AND s.claimed_at IS NOT NULL ORDER BY s.claimed_at`),
  ).map((r) => ({ ...r, amount: Number(r.amount), at: new Date(r.at) }));

const round = (n: number, digits = 2) => +n.toFixed(digits);
const tez = (m: number | null) => (m == null ? null : round(m / 1e6, 6));

export async function portfolio(db: Db, address: string, feeBps: number) {
  const [events, rent, rate, held] = await Promise.all([
    history(db, address, feeBps),
    rentRows(db, address),
    currentRate(db),
    db
      .execute(
        sql`
        SELECT c.slug, c.contract, h.token_id AS "tokenId", t.name, h.amount,
               (SELECT min(l.price_mutez) FROM listings l WHERE l.contract = h.contract AND l.status = 'active' AND (l.expires_at IS NULL OR l.expires_at > now())) AS floor
        FROM holdings h JOIN collections c ON c.contract = h.contract JOIN tokens t ON t.contract = h.contract AND t.token_id = h.token_id
        WHERE h.owner = ${address} AND h.amount > 0 ORDER BY c.slug, h.token_id`,
      )
      .then((r) => rowsOf<{ slug: string; contract: string; tokenId: string; name: string; amount: string; floor: string | null }>(r)),
  ]);
  const { entries, positions } = ledger(address, events);
  const costs = new Map(positions.map((p) => [p.item, p]));
  const rows = held.map((h) => {
    const amount = Number(h.amount);
    const known = costs.get(`${h.contract}:${h.tokenId}`);
    // The chain is right about the amount; a cost for another amount is no cost.
    const cost = known?.amount === amount ? known : undefined;
    const value = h.floor == null ? null : Number(h.floor) * amount;
    return {
      slug: h.slug,
      tokenId: Number(h.tokenId),
      name: h.name,
      amount,
      /** At the collection's floor. */
      value: tez(value),
      cost: tez(cost?.costMutez ?? null),
      costUsd: cost?.costUsd == null ? null : round(cost.costUsd),
      gain: value == null || cost?.costMutez == null ? null : tez(value - cost.costMutez),
    };
  });
  const sum = <T>(list: T[], pick: (x: T) => number | null) => list.reduce((a, x) => a + (pick(x) ?? 0), 0);
  const sales = entries.filter((e) => e.side === "sell");
  const withCost = rows.filter((r) => r.gain != null);
  return {
    xtzUsd: rate.usd,
    positions: rows,
    totals: {
      value: round(sum(rows, (r) => r.value), 6),
      /** Cost and unrealised gain cover only the positions whose cost is known. */
      cost: round(sum(withCost, (r) => r.cost), 6),
      unrealised: round(sum(withCost, (r) => r.gain), 6),
      unknownCost: rows.length - withCost.length,
      realised: tez(sum(sales, (s) => s.gainMutez))!,
      realisedUsd: round(sum(sales, (s) => s.gainUsd)),
      sales: sales.length,
      salesUnknownCost: sales.filter((s) => s.gainMutez == null).length,
      rent: tez(sum(rent, (r) => r.amount))!,
      rentUsd: round(sum(rent, (r) => (r.xtzUsd == null ? null : (r.amount / 1e6) * r.xtzUsd))),
    },
    years: [...new Set([...entries.map((e) => e.ts.getUTCFullYear()), ...rent.map((r) => r.at.getUTCFullYear())])].sort((a, b) => b - a),
  };
}

/**
 * What the account's items were worth at each day's floor. Holdings on past
 * days are found by undoing its activity, newest first.
 */
export async function portfolioHistory(db: Db, address: string, days: number, now = new Date()) {
  const [held, moves, floors] = await Promise.all([
    db.execute(sql`SELECT c.slug, sum(h.amount) AS n FROM holdings h JOIN collections c ON c.contract = h.contract WHERE h.owner = ${address} AND h.amount > 0 GROUP BY c.slug`).then((r) => rowsOf<{ slug: string; n: string }>(r)),
    db
      .execute(
        sql`SELECT c.slug, to_char(a.ts AT TIME ZONE 'utc', 'YYYY-MM-DD') AS day, sum(CASE WHEN a.to_addr = ${address} THEN a.amount ELSE -a.amount END) AS n
        FROM activity a JOIN collections c ON c.contract = a.contract
        WHERE a.kind IN ('sale', 'mint', 'transfer') AND a.from_addr <> a.to_addr AND (a.from_addr = ${address} OR a.to_addr = ${address}) AND a.ts > now() - ${days + 1} * interval '1 day'
        GROUP BY 1, 2`,
      )
      .then((r) => rowsOf<{ slug: string; day: string; n: string }>(r)),
    db
      .execute(
        sql`SELECT slug, to_char(day, 'YYYY-MM-DD') AS day, floor_mutez AS floor FROM collection_stats_daily
        WHERE floor_mutez IS NOT NULL AND slug IN (
          SELECT c.slug FROM collections c WHERE EXISTS (SELECT 1 FROM holdings h WHERE h.contract = c.contract AND h.owner = ${address})
             OR EXISTS (SELECT 1 FROM activity a WHERE a.contract = c.contract AND (a.from_addr = ${address} OR a.to_addr = ${address})))
        ORDER BY day`,
      )
      .then((r) => rowsOf<{ slug: string; day: string; floor: string }>(r)),
  ]);
  const units = new Map(held.map((h) => [h.slug, Number(h.n)]));
  const byDay = Map.groupBy(moves, (m) => m.day);
  const series = Map.groupBy(floors, (f) => f.slug);
  /** That day's floor, or the last one known before it. */
  const floorOn = (slug: string, day: string) => Number(series.get(slug)?.findLast((f) => f.day <= day)?.floor ?? 0);
  const out: { day: string; value: number }[] = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(now.getTime() - i * DAY).toISOString().slice(0, 10);
    let value = 0;
    for (const [slug, n] of units) if (n > 0) value += n * floorOn(slug, day);
    out.push({ day, value: round(value / 1e6, 6) });
    for (const m of byDay.get(day) ?? []) units.set(m.slug, (units.get(m.slug) ?? 0) - Number(m.n));
  }
  return out.reverse();
}

/** Text from token names must not become a formula when a spreadsheet opens the file. */
const cell = (v: string | number | null) => {
  if (v == null) return "";
  if (typeof v === "number") return String(v);
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** One line for each event of a year (UTC), for a tax adviser or accounting software. */
export async function taxCsv(db: Db, address: string, feeBps: number, year: number) {
  const [events, rent] = await Promise.all([history(db, address, feeBps), rentRows(db, address)]);
  // All of history goes in, because what was sold this year may be years old.
  const { entries } = ledger(address, events);
  const usd = (n: number | null) => (n == null ? null : round(n));
  type Line = { at: Date; cells: (string | number | null)[] };
  const lines: Line[] = entries.map((e) => {
    const x = e as typeof e & Named;
    const total = x.priceMutez == null ? null : x.priceMutez * x.amount;
    return {
      at: x.ts,
      cells: [
        x.ts.toISOString(), x.side, x.collection, x.tokenId, x.name, x.amount, tez(x.priceMutez), tez(total),
        x.side === "sell" ? tez(total! - x.netMutez!) : null, tez(x.netMutez), tez(x.costMutez), tez(x.gainMutez),
        x.xtzUsd, usd(x.netUsd), usd(x.costUsd), usd(x.gainUsd), x.op,
      ],
    };
  });
  for (const r of rent) {
    lines.push({ at: r.at, cells: [r.at.toISOString(), "rent", r.collection, null, r.period, null, null, tez(r.amount), null, tez(r.amount), null, null, r.xtzUsd, r.xtzUsd == null ? null : usd((r.amount / 1e6) * r.xtzUsd), null, null, null] });
  }
  const head = ["time_utc", "type", "collection", "token_id", "item", "units", "unit_price_xtz", "total_xtz", "fees_and_royalty_xtz", "net_xtz", "cost_xtz", "gain_xtz", "xtz_usd", "net_usd", "cost_usd", "gain_usd", "operation"];
  return [head, ...lines.filter((l) => l.at.getUTCFullYear() === year).sort((a, b) => a.at.getTime() - b.at.getTime()).map((l) => l.cells)].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
