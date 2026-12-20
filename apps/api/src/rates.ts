// The XTZ/USD price service. Reads Coinbase once a minute and keeps each
// reading, so any amount can be shown in USD at today's rate or a past one.

import { desc, lte, sql } from "drizzle-orm";
import type { Db } from "./db/client";
import { xtzUsdRates } from "./db/schema";

const SOURCE = "https://api.exchange.coinbase.com/products/XTZ-USD/ticker";
/** Used only until the first reading arrives. */
export const FALLBACK_XTZ_USD = 0.22;

export async function currentRate(db: Db): Promise<{ usd: number; at: string | null }> {
  const [row] = await db.select().from(xtzUsdRates).orderBy(desc(xtzUsdRates.ts)).limit(1);
  return row ? { usd: row.usd, at: row.ts.toISOString() } : { usd: FALLBACK_XTZ_USD, at: null };
}

/** The last reading at or before a time, or null if none was taken yet. */
export async function rateAt(db: Db, at: Date): Promise<number | null> {
  const [row] = await db.select().from(xtzUsdRates).where(lte(xtzUsdRates.ts, at)).orderBy(desc(xtzUsdRates.ts)).limit(1);
  return row?.usd ?? null;
}

export async function recordRate(db: Db, usd: number, now = new Date()) {
  if (!Number.isFinite(usd) || usd <= 0) throw new Error(`bad XTZ/USD rate: ${usd}`);
  const minute = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  await db.insert(xtzUsdRates).values({ ts: minute, usd }).onConflictDoUpdate({ target: xtzUsdRates.ts, set: { usd: sql`excluded.usd` } });
}

export async function fetchRate(fetcher: typeof fetch = fetch): Promise<number> {
  const res = await fetcher(SOURCE, { signal: AbortSignal.timeout(8000), headers: { "user-agent": "terrastra-api" } });
  if (!res.ok) throw new Error(`Coinbase answered ${res.status}`);
  return Number(((await res.json()) as { price: string }).price);
}

/** Read now and every minute until stopped. A failed reading keeps the last one. */
export function startRates(db: Db, log: { warn(o: object, m: string): void }) {
  const tick = () => fetchRate().then((usd) => recordRate(db, usd)).catch((err) => log.warn({ err: String(err) }, "XTZ/USD reading failed"));
  void tick();
  const timer = setInterval(tick, 60_000);
  return () => clearInterval(timer);
}
