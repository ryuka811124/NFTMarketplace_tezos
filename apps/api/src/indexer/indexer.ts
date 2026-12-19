// The chain indexer. It reads TzKT for the collections flagged `indexed` and
// for the Terrastra contracts, and writes tokens, holdings, listings, offers,
// activity, drops, rent and the copy of the verification registry. What each
// contract event does is in events.ts.
//
// It only processes blocks that are final: Tezos (Tenderbake) finalises a
// block two levels after it is baked, so nothing indexed is ever rolled back.
// Each chunk of levels is written in one transaction together with the new
// position, so a crash part-way through simply repeats that chunk.

import { and, eq, inArray, sql } from "drizzle-orm";
import { rowsOf, type Db } from "../db/client";
import { activity, collections, holdings, indexerState, tokens, type TokenTrait } from "../db/schema";
import { applyEvents, type ContractRoles } from "./events";
import type { Tzkt, TzktToken, TzktTransfer } from "./tzkt";

export const FINALITY_LEVELS = 2;
const PAGE = 1000;

export interface IndexerOptions extends ContractRoles {
  name?: string;
  /** Levels per transaction. */
  chunk?: number;
  /** Where to start when there is no saved position; defaults to the contracts' first activity. */
  startLevel?: number;
  log?: (msg: string) => void;
}

/* --------------------------------------------------------------- Helpers */

async function paged<T extends { id: number }>(fetchPage: (afterId?: number) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  let afterId: number | undefined;
  for (;;) {
    const page = await fetchPage(afterId);
    out.push(...page);
    if (page.length < PAGE) return out;
    afterId = page.at(-1)!.id;
  }
}

/** TZIP-21 metadata to the token row. Traits get their rarity in refreshRarity. */
export function tokenFromMetadata(t: TzktToken) {
  const m = t.metadata ?? {};
  const mime = m.mimeType ?? (Array.isArray(m.formats) ? m.formats.find((f) => f?.uri === m.artifactUri)?.mimeType : undefined);
  const traits: TokenTrait[] = (m.attributes ?? [])
    .filter((a) => a && typeof a.name === "string")
    .map((a) => ({ type: a.name, value: String(a.value), rarity: 0 }));
  return {
    contract: t.contract.address,
    tokenId: Number(t.tokenId),
    name: typeof m.name === "string" && m.name ? m.name.slice(0, 200) : `#${t.tokenId}`,
    media: String(m.displayUri ?? m.artifactUri ?? m.thumbnailUri ?? ""),
    description: typeof m.description === "string" ? m.description.slice(0, 5_000) : null,
    artifactUri: typeof m.artifactUri === "string" ? m.artifactUri.slice(0, 500) : null,
    mime: typeof mime === "string" ? mime.slice(0, 100) : null,
    traits,
  };
}

/* ------------------------------------------------------------ The indexer */

export async function indexedContracts(db: Db) {
  return (await db.select({ contract: collections.contract }).from(collections).where(eq(collections.indexed, true))).map(
    (r) => r.contract,
  );
}

const saveLevel = (db: Db, name: string, level: number) =>
  db
    .insert(indexerState)
    .values({ name, level })
    .onConflictDoUpdate({ target: indexerState.name, set: { level, updatedAt: new Date() } });

/**
 * Index every final level not yet indexed, in chunks. Returns the last level
 * indexed, or null when there is nothing to index.
 */
export async function indexOnce(db: Db, tzkt: Tzkt, opts: IndexerOptions = {}): Promise<number | null> {
  const name = opts.name ?? "main";
  const chunk = opts.chunk ?? 5_000;
  const log = opts.log ?? (() => {});
  const contracts = await indexedContracts(db);
  const platform = [opts.marketplace, opts.drops, opts.registry, opts.rent].filter((c): c is string => !!c);
  if (!contracts.length && !platform.length) return null;

  const [state] = await db.select().from(indexerState).where(eq(indexerState.name, name));
  let from: number;
  if (state) from = state.level + 1;
  else if (opts.startLevel != null) from = opts.startLevel;
  else {
    const firsts = await Promise.all([...contracts, ...platform].map((c) => tzkt.firstActivity(c)));
    const known = firsts.filter((l): l is number => l != null);
    if (!known.length) return null;
    from = Math.min(...known);
  }

  // A collection added after the indexer started still needs its earlier blocks.
  const states = new Set((await db.select({ name: indexerState.name }).from(indexerState)).map((r) => r.name));
  for (const contract of contracts) {
    const key = `${name}:${contract}`;
    if (states.has(key)) continue;
    const first = state ? await tzkt.firstActivity(contract) : null;
    if (state && first != null && first <= state.level) {
      log(`catching up on ${contract} from level ${first}`);
      for (let a = first; a <= state.level; a += chunk) {
        await indexRange(db, tzkt, { contracts: [contract], roles: {}, fromLevel: a, toLevel: Math.min(a + chunk - 1, state.level) });
      }
    }
    await saveLevel(db, key, state?.level ?? from - 1);
  }

  const final = (await tzkt.headLevel()) - FINALITY_LEVELS;
  if (from > final) return state?.level ?? null;

  let last = from - 1;
  while (last < final) {
    const to = Math.min(last + chunk, final);
    await indexRange(db, tzkt, { contracts, roles: opts, fromLevel: last + 1, toLevel: to }, (tx) => saveLevel(tx, name, to));
    if (to - last > 10) log(`indexed levels ${last + 1}-${to}`);
    last = to;
  }
  return last;
}

async function indexRange(
  db: Db,
  tzkt: Tzkt,
  r: { contracts: string[]; roles: ContractRoles; fromLevel: number; toLevel: number },
  /** Runs in the same transaction as the writes. */
  done: (tx: Db) => Promise<unknown> = async () => {},
) {
  const range = { fromLevel: r.fromLevel, toLevel: r.toLevel, limit: PAGE };
  const { marketplace, drops, registry, rent } = r.roles;
  const emitters = [...new Set([marketplace, drops, registry, rent, ...r.contracts].filter((c): c is string => !!c))];
  const [transfers, tokenRows, events] = await Promise.all([
    r.contracts.length ? paged((afterId) => tzkt.transfers({ contracts: r.contracts, afterId, ...range })) : [],
    r.contracts.length ? paged((afterId) => tzkt.tokens({ contracts: r.contracts, afterId, ...range })) : [],
    emitters.length ? paged((afterId) => tzkt.events({ contracts: emitters, afterId, ...range })) : [],
  ]);
  if (!transfers.length && !tokenRows.length && !events.length) return void (await done(db));

  const opIds = [...new Set([...transfers, ...events].map((x) => x.transactionId).filter((x): x is number => x != null))];
  const priced = new Set(["buy", "accept_offer", "drop_mint", "rent_open"]);
  const pricedLevels = [...new Set(events.filter((e) => priced.has(e.tag)).map((e) => e.level))];
  const [hashes, quotes] = await Promise.all([tzkt.operationHashes(opIds), pricedLevels.length ? tzkt.usdQuotes(pricedLevels) : new Map<number, number>()]);
  const opHash = (x: { transactionId?: number; id: number }) => (x.transactionId != null ? hashes.get(x.transactionId) : undefined) ?? `id:${x.id}`;

  await db.transaction(async (tx) => {
    const tdb = tx as unknown as Db;
    // Tokens first, so transfers and events can refer to them.
    if (tokenRows.length) await upsertTokens(tdb, tokenRows);
    // Sales are recorded from marketplace events; the token transfer inside
    // the same operation is then not recorded a second time as a transfer.
    const { saleOps, mintPrices } = await applyEvents(tdb, events, { opHash, quotes, indexed: new Set(r.contracts), roles: r.roles });
    if (transfers.length) {
      // Sales indexed earlier, when this range is being caught up on.
      const all = [...new Set(transfers.map(opHash))];
      for (let i = 0; i < all.length; i += 500) {
        const known = await tdb.selectDistinct({ hash: activity.opHash }).from(activity).where(and(eq(activity.kind, "sale"), inArray(activity.opHash, all.slice(i, i + 500))));
        for (const k of known) saleOps.add(k.hash);
      }
    }
    await applyTransfers(tdb, transfers, { opHash, saleOps, mintPrices });
    const touched = [...new Set(tokenRows.map((t) => t.contract.address))];
    for (const contract of touched) await refreshRarity(tdb, contract);
    await done(tdb);
  });
}

async function upsertTokens(db: Db, rows: TzktToken[]) {
  for (const t of rows) {
    const v = tokenFromMetadata(t);
    await db
      .insert(tokens)
      .values(v)
      .onConflictDoUpdate({ target: [tokens.contract, tokens.tokenId], set: { name: v.name, media: v.media, description: v.description, artifactUri: v.artifactUri, mime: v.mime, traits: v.traits } });
  }
}

async function applyTransfers(db: Db, rows: TzktTransfer[], ctx: { opHash: (x: TzktTransfer) => string; saleOps: Set<string>; mintPrices: Map<string, { priceMutez: number; xtzUsd: number | null }> }) {
  for (const t of rows) {
    const contract = t.token.contract.address;
    const tokenId = Number(t.token.tokenId);
    const amount = Number(t.amount);
    if (t.from) {
      await db
        .update(holdings)
        .set({ amount: sql`${holdings.amount} - ${amount}` })
        .where(and(eq(holdings.contract, contract), eq(holdings.tokenId, tokenId), eq(holdings.owner, t.from.address)));
    }
    if (t.to) {
      await db
        .insert(holdings)
        .values({ contract, tokenId, owner: t.to.address, amount })
        .onConflictDoUpdate({
          target: [holdings.contract, holdings.tokenId, holdings.owner],
          set: { amount: sql`${holdings.amount} + ${amount}` },
        });
    }
    const hash = ctx.opHash(t);
    if (!ctx.saleOps.has(hash)) {
      const paid = t.from ? undefined : ctx.mintPrices.get(hash);
      await db.insert(activity).values({
        opHash: hash,
        level: t.level,
        ts: new Date(t.timestamp),
        kind: t.from ? "transfer" : "mint",
        contract,
        tokenId,
        fromAddr: t.from?.address ?? "Mint",
        toAddr: t.to?.address ?? "Burn",
        amount,
        priceMutez: paid?.priceMutez ?? null,
        xtzUsd: paid?.xtzUsd ?? null,
      });
    }
  }
  await db.delete(holdings).where(sql`${holdings.amount} <= 0`);
}

/** Trait rarity (% of the collection's tokens with that value) and rarity rank. */
export async function refreshRarity(db: Db, contract: string) {
  const rows = await db.select({ tokenId: tokens.tokenId, traits: tokens.traits }).from(tokens).where(eq(tokens.contract, contract));
  if (!rows.length) return;
  const counts = new Map<string, number>();
  for (const r of rows) for (const t of r.traits) counts.set(`${t.type}\u0000${t.value}`, (counts.get(`${t.type}\u0000${t.value}`) ?? 0) + 1);
  const scored = rows.map((r) => {
    const traits = r.traits.map((t) => ({ ...t, rarity: +((counts.get(`${t.type}\u0000${t.value}`)! / rows.length) * 100).toFixed(1) }));
    return { tokenId: r.tokenId, traits, score: traits.reduce((a, t) => a + 100 / Math.max(t.rarity, 0.1), 0) };
  });
  scored.sort((a, b) => b.score - a.score || a.tokenId - b.tokenId);
  for (const [i, s] of scored.entries()) {
    await db.update(tokens).set({ traits: s.traits, rank: i + 1 }).where(and(eq(tokens.contract, contract), eq(tokens.tokenId, s.tokenId)));
  }
}

/**
 * Recompute market figures for indexed collections from indexed data:
 * 24-hour volume and sales, total volume, owners, listed share, the change in
 * floor against yesterday's sparkline point, and today's floor as the last
 * sparkline point (one point per UTC day, 30 days kept). The same figures go
 * into collection_stats_daily, which keeps every day for charts.
 */
export async function refreshStats(db: Db, now = new Date()) {
  const cols = await db.select().from(collections).where(eq(collections.indexed, true));
  if (!cols.length) return;
  const day = new Date(now.getTime() - 86_400_000);
  for (const c of cols) {
    const [row] = rowsOf<{ vol1d: string | null; sales1d: number; volTotal: string | null; owners: number; listed: number; total: number; floor: string | null }>(
      await db.execute(sql`
        SELECT
          (SELECT sum(price_mutez * amount) FROM activity WHERE contract = ${c.contract} AND kind = 'sale' AND ts > ${day}) AS "vol1d",
          (SELECT count(*)::int FROM activity WHERE contract = ${c.contract} AND kind = 'sale' AND ts > ${day}) AS "sales1d",
          (SELECT sum(price_mutez * amount) FROM activity WHERE contract = ${c.contract} AND kind = 'sale') AS "volTotal",
          (SELECT count(DISTINCT owner)::int FROM holdings WHERE contract = ${c.contract} AND amount > 0) AS owners,
          (SELECT count(DISTINCT token_id)::int FROM listings WHERE contract = ${c.contract}
             AND status = 'active' AND (expires_at IS NULL OR expires_at > now())) AS listed,
          (SELECT count(*)::int FROM tokens WHERE contract = ${c.contract}) AS total,
          (SELECT min(price_mutez) FROM listings WHERE contract = ${c.contract}
             AND status = 'active' AND (expires_at IS NULL OR expires_at > now())) AS floor`),
    );
    const [prev] = rowsOf<{ spark: number[] | null; updatedAt: string | Date | null }>(
      await db.execute(sql`SELECT spark, updated_at AS "updatedAt" FROM collection_stats WHERE slug = ${c.slug}`),
    );
    if (row.total !== c.supply) await db.update(collections).set({ supply: row.total }).where(eq(collections.slug, c.slug));
    const floor = row.floor == null ? null : Number(row.floor) / 1e6;
    const spark = [...(prev?.spark ?? [])];
    // A run later on the same UTC day replaces today's point instead of adding one.
    const sameDay = prev?.updatedAt != null && new Date(prev.updatedAt).toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
    if (sameDay && spark.length) spark.pop();
    const lastPoint = spark.at(-1);
    if (floor != null) spark.push(floor);
    const values = {
      slug: c.slug,
      vol1dMutez: Number(row.vol1d ?? 0),
      sales1d: row.sales1d,
      volTotalMutez: Number(row.volTotal ?? 0),
      owners: row.owners,
      listedPct: row.total ? +((row.listed / row.total) * 100).toFixed(1) : 0,
      floorChangePct: floor != null && lastPoint ? +(((floor - lastPoint) / lastPoint) * 100).toFixed(1) : 0,
      spark: spark.slice(-30),
      updatedAt: now,
    };
    await db.execute(sql`
      INSERT INTO collection_stats (slug, vol_1d_mutez, sales_1d, vol_total_mutez, owners, listed_pct, floor_change_pct, spark, updated_at)
      VALUES (${values.slug}, ${values.vol1dMutez}, ${values.sales1d}, ${values.volTotalMutez}, ${values.owners}, ${values.listedPct},
              ${values.floorChangePct}, ${JSON.stringify(values.spark)}::jsonb, ${values.updatedAt})
      ON CONFLICT (slug) DO UPDATE SET vol_1d_mutez = excluded.vol_1d_mutez, sales_1d = excluded.sales_1d,
        vol_total_mutez = excluded.vol_total_mutez, owners = excluded.owners, listed_pct = excluded.listed_pct,
        floor_change_pct = excluded.floor_change_pct, spark = excluded.spark, updated_at = excluded.updated_at`);
    const today = now.toISOString().slice(0, 10);
    await db.execute(sql`
      INSERT INTO collection_stats_daily (slug, day, floor_mutez, vol_mutez, sales, owners, listed_pct)
      SELECT ${c.slug}, ${today}::date, ${row.floor}::bigint, coalesce(sum(price_mutez * amount), 0), count(*)::int, ${row.owners}::int, ${values.listedPct}::float8
      FROM activity WHERE contract = ${c.contract} AND kind = 'sale' AND (ts AT TIME ZONE 'utc')::date = ${today}::date
      ON CONFLICT (slug, day) DO UPDATE SET floor_mutez = excluded.floor_mutez, vol_mutez = excluded.vol_mutez,
        sales = excluded.sales, owners = excluded.owners, listed_pct = excluded.listed_pct`);
  }
}

