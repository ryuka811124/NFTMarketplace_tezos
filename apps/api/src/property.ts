// Property figures: what was appraised, what the market implies, what was paid.

import { and, desc, eq, sql } from "drizzle-orm";
import { rowsOf, type Db } from "./db/client";
import { collections, propertyUpdates } from "./db/schema";

const usd = (n: number) => +n.toFixed(2);

export async function propertyFigures(db: Db, slug: string) {
  const [c] = await db.select().from(collections).where(and(eq(collections.slug, slug), sql`${collections.moderation} <> 'hidden'`));
  const estate = c?.display.estate;
  if (!estate) return null;
  const [updates, rent, implied] = await Promise.all([
    db.select().from(propertyUpdates).where(eq(propertyUpdates.slug, slug)).orderBy(propertyUpdates.day, propertyUpdates.id),
    db
      .execute(
        sql`SELECT d.rent_contract AS "rentContract", d.id, d.period, d.opened_at AS at, d.status, d.total_mutez AS total, d.xtz_usd AS rate, d.deadline,
              count(s.holder)::int AS holders, coalesce(sum(s.amount_mutez) FILTER (WHERE s.claimed_at IS NOT NULL), 0) AS claimed
            FROM rent_distributions d LEFT JOIN rent_shares s ON s.rent_contract = d.rent_contract AND s.distribution_id = d.id
            WHERE d.contract = ${c.contract} AND d.status IN ('final', 'closed') GROUP BY d.rent_contract, d.id ORDER BY d.opened_at`,
      )
      .then((r) => rowsOf<{ rentContract: string; id: string; period: string; at: string; status: string; total: string; rate: number | null; deadline: string; holders: number; claimed: string }>(r)),
    // What buyers paid for a unit, times all units: what they think the property is worth.
    db
      .execute(
        sql`SELECT to_char(a.ts AT TIME ZONE 'utc', 'YYYY-MM-DD') AS day, sum(a.price_mutez / 1e6 * a.xtz_usd * a.amount) / sum(a.amount * coalesce(t.units, 1)) AS unit
            FROM activity a JOIN tokens t ON t.contract = a.contract AND t.token_id = a.token_id
            WHERE a.contract = ${c.contract} AND a.kind = 'sale' AND NOT a.excluded AND a.xtz_usd IS NOT NULL AND a.price_mutez IS NOT NULL
            GROUP BY 1 ORDER BY 1`,
      )
      .then((r) => rowsOf<{ day: string; unit: number }>(r)),
  ]);
  const newest = <K extends "valuationUsd" | "occupancyPct" | "nextPayout" | "areaRentUsd" | "areaVacancyPct">(key: K) => updates.findLast((u) => u[key] != null);
  const paid = rent.map((r) => {
    const total = (Number(r.total) / 1e6) * (r.rate ?? 0);
    return {
      id: Number(r.id),
      period: r.period,
      at: new Date(r.at).toISOString(),
      totalTez: Number(r.total) / 1e6,
      totalUsd: r.rate == null ? null : usd(total),
      perUnitUsd: r.rate == null ? null : +(total / estate.totalUnits).toFixed(4),
      holders: r.holders,
      collectedPct: Number(r.total) ? Math.round((Number(r.claimed) / Number(r.total)) * 100) : 0,
      demo: r.rentContract.startsWith("demo:"),
    };
  });
  const lastYear = paid.filter((r) => Date.parse(r.at) > Date.now() - 365 * 86_400_000);
  const perUnit = lastYear.reduce((a, r) => a + (r.perUnitUsd ?? 0), 0);
  const valuation = newest("valuationUsd");
  const area = newest("areaRentUsd") ?? newest("areaVacancyPct");
  const today = new Date().toISOString().slice(0, 10);
  const next = newest("nextPayout");
  return {
    appraisals: updates.filter((u) => u.valuationUsd != null).map((u) => ({ day: u.day, usd: u.valuationUsd!, source: u.source })),
    implied: implied.map((i) => ({ day: i.day, usd: Math.round(Number(i.unit) * estate.totalUnits) })),
    valuation: valuation ? { usd: valuation.valuationUsd!, day: valuation.day, source: valuation.source } : null,
    occupancy: updates.filter((u) => u.occupancyPct != null).map((u) => ({ day: u.day, pct: u.occupancyPct! })),
    nextPayout: next && next.nextPayout! >= today ? next.nextPayout : null,
    area: area ? { rentUsd: area.areaRentUsd, vacancyPct: area.areaVacancyPct, day: area.day, source: area.source } : null,
    rent: paid.reverse(),
    /** Rent of the last twelve months for a unit, against its issue price. */
    yieldPct: lastYear.length && estate.unitPriceUsd ? +((perUnit / estate.unitPriceUsd) * 100).toFixed(2) : null,
    paidTimes: lastYear.length,
  };
}

/* ------------------------------------------------------------------ Rent */

/** Rent an address can collect now, or has collected. */
export async function rentOf(db: Db, address: string) {
  type R = { rentContract: string; id: string; period: string; slug: string; name: string; amount: string; deadline: string; claimedAt: string | null; status: string };
  const rows = rowsOf<R>(
    await db.execute(sql`
      SELECT s.rent_contract AS "rentContract", s.distribution_id AS id, d.period, c.slug, c.name, s.amount_mutez AS amount, d.deadline, s.claimed_at AS "claimedAt", d.status
      FROM rent_shares s JOIN rent_distributions d ON d.rent_contract = s.rent_contract AND d.id = s.distribution_id JOIN collections c ON c.contract = d.contract
      WHERE s.holder = ${address} AND (d.status = 'final' OR s.claimed_at IS NOT NULL) ORDER BY d.opened_at DESC LIMIT 200`),
  );
  return rows.map((r) => ({ rentContract: r.rentContract, id: Number(r.id), period: r.period, slug: r.slug, name: r.name, amount: Number(r.amount) / 1e6, deadline: new Date(r.deadline).toISOString(), claimedAt: r.claimedAt && new Date(r.claimedAt).toISOString() }));
}

export interface Share {
  holder: string;
  units: number;
  mutez: number;
}

/**
 * Split an amount by units held. Every share is rounded down, and the mutez
 * left over go one each to the largest remainders, so that the sum is exact:
 * the contract accepts nothing else.
 */
export function splitRent(holders: { holder: string; units: number }[], totalMutez: number): Share[] {
  const units = holders.reduce((a, h) => a + BigInt(h.units), 0n);
  if (units === 0n) return [];
  const total = BigInt(totalMutez);
  const parts = holders.map((h) => ({ ...h, mutez: Number((total * BigInt(h.units)) / units), rest: (total * BigInt(h.units)) % units }));
  let left = totalMutez - parts.reduce((a, p) => a + p.mutez, 0);
  for (const p of [...parts].sort((a, b) => (a.rest === b.rest ? (a.holder < b.holder ? -1 : 1) : a.rest > b.rest ? -1 : 1))) {
    if (left-- <= 0) break;
    p.mutez++;
  }
  return parts.filter((p) => p.mutez > 0).map(({ holder, units, mutez }) => ({ holder, units, mutez }));
}

/** Who held a token at a block, from TzKT. */
export async function holdersAt(tzktUrl: string, contract: string, tokenId: number, level: number) {
  const out: { holder: string; units: number }[] = [];
  const PAGE = 1_000;
  for (let offset = 0; ; offset += PAGE) {
    const url = `${tzktUrl}/v1/tokens/historical_balances/${level}?token.contract=${contract}&token.tokenId=${tokenId}&balance.ne=0&sort.asc=id&limit=${PAGE}&offset=${offset}&select=account,balance`;
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw Object.assign(new Error(`TzKT answered ${res.status}. Try again in a moment.`), { statusCode: 502 });
    const rows = (await res.json()) as { account: { address: string }; balance: string }[];
    for (const r of rows) if (Number(r.balance) > 0) out.push({ holder: r.account.address, units: Number(r.balance) });
    if (rows.length < PAGE) return out;
  }
}

export const latestUpdates = (db: Db, slug: string) => db.select().from(propertyUpdates).where(eq(propertyUpdates.slug, slug)).orderBy(desc(propertyUpdates.day)).limit(50);
