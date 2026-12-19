// What partner games report about items, sets to complete, and quests.

import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { rowsOf, type Db } from "./db/client";
import { collections, equipped, holdings, itemSets, matches, matchItems, questAwards, questEvents, quests, type QuestStep, type SetPiece } from "./db/schema";

/* ----------------------------------------------------------------- Items */

export interface ItemRef {
  slug: string;
  tokenId: number;
}

/** Those of the items that the player really holds. A game cannot report others. */
async function heldBy(db: Db, address: string, items: ItemRef[]) {
  if (!items.length) return [];
  const slugs = [...new Set(items.map((i) => i.slug))];
  const rows = await db
    .select({ slug: collections.slug, contract: holdings.contract, tokenId: holdings.tokenId })
    .from(holdings)
    .innerJoin(collections, eq(collections.contract, holdings.contract))
    .where(and(eq(holdings.owner, address), sql`${holdings.amount} > 0`, inArray(collections.slug, slugs), inArray(holdings.tokenId, items.map((i) => i.tokenId))));
  const wanted = new Set(items.map((i) => `${i.slug}:${i.tokenId}`));
  return rows.filter((r) => wanted.has(`${r.slug}:${r.tokenId}`));
}

export interface Match {
  id: string;
  game: string;
  endedAt: Date;
  players: { address: string; result: "win" | "loss" | "draw"; items: ItemRef[] }[];
}

/** Record a match once. Items that a player does not hold are named in the answer and not counted. */
export async function addMatch(db: Db, keyId: number, m: Match) {
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    const [row] = await tx.insert(matches).values({ keyId, ref: m.id, game: m.game, endedAt: m.endedAt }).onConflictDoNothing().returning({ id: matches.id });
    if (!row) return { counted: 0, ignored: [], repeated: true };
    const ignored: (ItemRef & { address: string })[] = [];
    let counted = 0;
    for (const p of m.players) {
      const held = await heldBy(tx, p.address, p.items);
      const keys = new Set(held.map((h) => `${h.slug}:${h.tokenId}`));
      ignored.push(...p.items.filter((i) => !keys.has(`${i.slug}:${i.tokenId}`)).map((i) => ({ ...i, address: p.address })));
      if (held.length) {
        await tx.insert(matchItems).values(held.map((h) => ({ matchId: row.id, contract: h.contract, tokenId: h.tokenId, address: p.address, result: p.result }))).onConflictDoNothing();
        counted += held.length;
      }
    }
    return { counted, ignored, repeated: false };
  });
}

/** Replace what a player has switched on in one game. */
export async function setEquipped(db: Db, keyId: number, address: string, items: ItemRef[]) {
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    await tx.delete(equipped).where(and(eq(equipped.keyId, keyId), eq(equipped.address, address)));
    const held = await heldBy(tx, address, items);
    if (held.length) await tx.insert(equipped).values(held.map((h) => ({ keyId, address, contract: h.contract, tokenId: h.tokenId })));
    return { equipped: held.length };
  });
}

export async function itemUsage(db: Db, slug: string, tokenId: number) {
  const [c] = await db.select().from(collections).where(eq(collections.slug, slug));
  if (c?.category !== "games") return null;
  const [[t], byGame, [e]] = await Promise.all([
    db
      .execute(
        sql`SELECT count(*)::int AS matches, count(*) FILTER (WHERE result = 'win')::int AS wins, count(*) FILTER (WHERE result = 'draw')::int AS draws,
              count(DISTINCT address)::int AS players, max(m.ended_at) AS last, count(*) FILTER (WHERE m.ended_at > now() - interval '30 days')::int AS month
            FROM match_items i JOIN matches m ON m.id = i.match_id WHERE i.contract = ${c.contract} AND i.token_id = ${tokenId}`,
      )
      .then((r) => rowsOf<{ matches: number; wins: number; draws: number; players: number; last: string | null; month: number }>(r)),
    db
      .execute(sql`SELECT m.game, count(*)::int AS matches FROM match_items i JOIN matches m ON m.id = i.match_id WHERE i.contract = ${c.contract} AND i.token_id = ${tokenId} GROUP BY 1 ORDER BY 2 DESC LIMIT 5`)
      .then((r) => rowsOf<{ game: string; matches: number }>(r)),
    // Someone who sold the item does not have it on any more, whatever the game says.
    db
      .execute(
        sql`SELECT count(DISTINCT e.address)::int AS n FROM equipped e JOIN holdings h ON h.contract = e.contract AND h.token_id = e.token_id AND h.owner = e.address AND h.amount > 0
            WHERE e.contract = ${c.contract} AND e.token_id = ${tokenId}`,
      )
      .then((r) => rowsOf<{ n: number }>(r)),
  ]);
  return {
    matches: t.matches,
    wins: t.wins,
    draws: t.draws,
    winPct: t.matches ? Math.round((t.wins / t.matches) * 100) : null,
    last30Days: t.month,
    players: t.players,
    lastPlayed: t.last && new Date(t.last).toISOString(),
    games: byGame,
    equippedBy: e.n,
    demo: !c.indexed,
  };
}

/* ------------------------------------------------------------------ Sets */

const fits = (p: SetPiece): SQL => {
  const any: SQL[] = [];
  if (p.tokenIds?.length) any.push(sql`t.token_id IN (${sql.join(p.tokenIds.map((i) => sql`${i}`), sql`, `)})`);
  if (p.traits && Object.keys(p.traits).length) any.push(sql`t.traits @> ${JSON.stringify(Object.entries(p.traits).map(([type, value]) => ({ type, value })))}::jsonb`);
  return any.length ? sql`(${sql.join(any, sql` OR `)})` : sql`false`;
};

type SetRow = typeof itemSets.$inferSelect;

/** For every piece: the token that an address holds, and the cheapest one for sale. */
export async function setPieces(db: Db, set: SetRow, address: string | null) {
  const [c] = await db.select().from(collections).where(eq(collections.slug, set.collection));
  type R = { piece: number; held: string | null; tokenId: string | null; price: string | null; supply: number };
  const rows = rowsOf<R>(
    await db.execute(
      sql.join(
        set.pieces.map(
          (p, i) => sql`(SELECT ${i}::int AS piece,
            (SELECT h.token_id FROM holdings h JOIN tokens t ON t.contract = h.contract AND t.token_id = h.token_id
              WHERE h.contract = ${c.contract} AND h.owner = ${address ?? ""} AND h.amount > 0 AND ${fits(p)} ORDER BY h.token_id LIMIT 1) AS held,
            l.token_id AS "tokenId", l.price_mutez AS price, (SELECT count(*)::int FROM tokens t WHERE t.contract = ${c.contract} AND ${fits(p)}) AS supply
          FROM (SELECT 1) one LEFT JOIN LATERAL (SELECT l.token_id, l.price_mutez FROM live_listings l JOIN tokens t ON t.contract = l.contract AND t.token_id = l.token_id
              WHERE l.contract = ${c.contract} AND ${fits(p)} ORDER BY l.price_mutez, l.token_id LIMIT 1) l ON true)`,
        ),
        sql` UNION ALL `,
      ),
    ),
  );
  return set.pieces.map((p, i) => {
    const r = rows.find((x) => x.piece === i)!;
    return {
      name: p.name,
      traits: p.traits ?? null,
      /** How many tokens fit. */
      supply: r.supply,
      held: r.held == null ? null : `${set.collection}:${r.held}`,
      cheapest: r.tokenId == null ? null : { key: `${set.collection}:${r.tokenId}`, price: Number(r.price) / 1e6 },
    };
  });
}

export async function setView(db: Db, set: SetRow, address: string | null) {
  const pieces = await setPieces(db, set, address);
  return {
    slug: set.slug,
    name: set.name,
    blurb: set.blurb,
    collection: set.collection,
    endsAt: set.endsAt?.toISOString() ?? null,
    held: pieces.filter((p) => p.held).length,
    /** What the missing pieces cost now, or null if one is not for sale. */
    toComplete: pieces.every((p) => p.held || p.cheapest) ? +pieces.reduce((a, p) => a + (p.held ? 0 : p.cheapest!.price), 0).toFixed(6) : null,
    pieces,
  };
}

/* ---------------------------------------------------------------- Quests */

const CATEGORY = { estate: "property", games: "game", art: "art" } as const;
const ITEMS = (n: number, what: string) => `${n === 1 ? (what ? `a${/^[aeiou]/.test(what) ? "n" : ""} ${what} item` : "an item") : `${n} ${what ? `${what} ` : ""}items`}`;

function labelOf(s: QuestStep, setNames: Map<string, string>) {
  if (s.kind === "event") return s.label;
  if (s.kind === "play") return `Play ${s.count} ${s.count === 1 ? "match" : "matches"} with an item you hold`;
  if (s.kind === "set") return `Complete the set ${setNames.get(s.set) ?? s.set}`;
  const what = s.category ? CATEGORY[s.category] : "";
  return `${{ buy: "Buy", sell: "Sell", mint: "Mint", hold: "Hold" }[s.kind]} ${ITEMS(s.count, what)}`;
}

/** How far an address is. Only what the chain or a partner reported counts, and demo collections do not. */
async function stepDone(db: Db, address: string, s: QuestStep, since: Date, until: Date | null): Promise<number> {
  const one = async (q: SQL) => rowsOf<{ n: number }>(await db.execute(q))[0].n;
  const end = until ?? new Date("9999-12-31");
  const inCategory = "category" in s && s.category ? sql`AND c.category = ${s.category}` : sql``;
  switch (s.kind) {
    case "buy":
    case "sell":
      return one(sql`SELECT count(*)::int AS n FROM activity a JOIN collections c ON c.contract = a.contract
        WHERE a.kind = 'sale' AND NOT a.excluded AND c.indexed ${inCategory} AND ${s.kind === "buy" ? sql`a.to_addr` : sql`a.from_addr`} = ${address} AND a.ts BETWEEN ${since.toISOString()} AND ${end.toISOString()}`);
    case "mint":
      return one(sql`SELECT count(*)::int AS n FROM tokens t JOIN collections c ON c.contract = t.contract
        WHERE c.indexed ${inCategory} AND t.creator = ${address} AND t.created_at BETWEEN ${since.toISOString()} AND ${end.toISOString()}`);
    case "hold":
      return one(sql`SELECT count(*)::int AS n FROM holdings h JOIN collections c ON c.contract = h.contract WHERE c.indexed ${inCategory} AND h.owner = ${address} AND h.amount > 0`);
    case "set": {
      const [set] = await db.select().from(itemSets).where(eq(itemSets.slug, s.set));
      return set ? (await setPieces(db, set, address)).filter((p) => p.held).length : 0;
    }
    case "play":
      return one(sql`SELECT count(DISTINCT i.match_id)::int AS n FROM match_items i JOIN matches m ON m.id = i.match_id WHERE i.address = ${address} AND m.key_id IS NOT NULL AND m.ended_at BETWEEN ${since.toISOString()} AND ${end.toISOString()}`);
    case "event":
      return one(sql`SELECT count(*)::int AS n FROM quest_events WHERE address = ${address} AND event = ${s.event} AND created_at BETWEEN ${since.toISOString()} AND ${end.toISOString()}`);
  }
}

export async function questView(db: Db, q: typeof quests.$inferSelect, address: string | null) {
  const ids = q.steps.flatMap((s) => (s.kind === "set" ? [s.set] : []));
  const sets = ids.length ? await db.select().from(itemSets).where(inArray(itemSets.slug, ids)) : [];
  const names = new Map(sets.map((s) => [s.slug, s.name]));
  const steps = await Promise.all(
    q.steps.map(async (s) => {
      const count = s.kind === "set" ? (sets.find((x) => x.slug === s.set)?.pieces.length ?? 1) : s.count;
      const done = address ? Math.min(count, await stepDone(db, address, s, q.startsAt, q.endsAt)) : 0;
      return { label: labelOf(s, names), count, done, set: s.kind === "set" ? s.set : null, source: s.kind === "event" ? s.event.split(".")[0] : s.kind === "play" ? "game" : "chain" };
    }),
  );
  const award = address ? (await db.select().from(questAwards).where(and(eq(questAwards.quest, q.slug), eq(questAwards.address, address))))[0] : undefined;
  return {
    slug: q.slug,
    name: q.name,
    blurb: q.blurb,
    badge: q.badge,
    startsAt: q.startsAt.toISOString(),
    endsAt: q.endsAt?.toISOString() ?? null,
    steps,
    complete: steps.every((s) => s.done >= s.count),
    awardedAt: award?.createdAt.toISOString() ?? null,
  };
}

export const badgesOf = async (db: Db, address: string) =>
  (await db.select({ quest: quests.slug, badge: quests.badge, name: quests.name, at: questAwards.createdAt }).from(questAwards).innerJoin(quests, eq(quests.slug, questAwards.quest)).where(eq(questAwards.address, address)).orderBy(questAwards.createdAt));

export const addEvent = async (db: Db, keyId: number, e: { id: string; address: string; event: string }) =>
  (await db.insert(questEvents).values({ keyId, ref: e.id, address: e.address, event: e.event }).onConflictDoNothing().returning({ id: questEvents.id })).length > 0;
