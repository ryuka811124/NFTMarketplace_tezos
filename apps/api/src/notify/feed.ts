// Turns what happens on the chain into notifications and webhook calls.

import { and, asc, eq, gt, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { rowsOf, type Db } from "../db/client";
import { activity, alerts, collections, drops, holdings, indexerState, likes, offers, rentDistributions, rentShares, tokens, webhooks } from "../db/schema";
import { enqueue } from "../jobs";
import { notify, type Notice } from "./notify";

const CURSOR = "feed";
const tez = (mutez: number | string | null) => `${(Number(mutez ?? 0) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 })} tez`;
const live = (status: typeof offers.status, expires: typeof offers.expiresAt) => and(eq(status, "active"), or(isNull(expires), gt(expires, sql`now()`)));

/**
 * Read the activity added since the last time. The first run only notes where
 * the feed ends, so nobody is told about the past.
 */
export async function processFeed(db: Db, limit = 200): Promise<number> {
  const [cursor] = await db.select().from(indexerState).where(eq(indexerState.name, CURSOR));
  const save = (tx: Db, level: number) =>
    tx.insert(indexerState).values({ name: CURSOR, level }).onConflictDoUpdate({ target: indexerState.name, set: { level, updatedAt: new Date() } });
  if (!cursor) {
    const [{ last }] = await db.select({ last: sql<number>`coalesce(max(${activity.id}), 0)::int` }).from(activity);
    await save(db, last);
    return 0;
  }
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ a: activity, slug: collections.slug, collection: collections.name, item: tokens.name })
      .from(activity)
      .innerJoin(collections, eq(collections.contract, activity.contract))
      .leftJoin(tokens, and(eq(tokens.contract, activity.contract), eq(tokens.tokenId, activity.tokenId)))
      .where(gt(activity.id, cursor.level))
      .orderBy(asc(activity.id))
      .limit(limit);
    const out: Notice[] = [];
    for (const r of rows) out.push(...(await noticesFor(tx as unknown as Db, r)));
    await notify(tx as unknown as Db, out);
    if (rows.length) {
      await queueWebhooks(tx as unknown as Db, rows);
      await save(tx as unknown as Db, rows.at(-1)!.a.id);
    }
    return rows.length;
  });
}

type Row = { a: typeof activity.$inferSelect; slug: string; collection: string; item: string | null };

async function noticesFor(db: Db, { a, slug, item }: Row): Promise<Notice[]> {
  const name = item ?? `#${a.tokenId}`;
  const href = `/item/${slug}/${a.tokenId}`;
  const key = `activity:${a.id}`;
  const units = a.amount > 1 ? `${a.amount} units of ` : "";
  const total = tez((a.priceMutez ?? 0) * a.amount);
  const here = { contract: a.contract, tokenId: a.tokenId };
  switch (a.kind) {
    case "sale":
      return [
        { address: a.fromAddr, topic: "sales", key, href, title: `You sold ${units}${name}`, body: `For ${total}, before the marketplace fee and creator earnings.` },
        { address: a.toAddr, topic: "sales", key, href, title: `${units}${name} is yours`, body: `Bought for ${total}.` },
      ];
    case "offer": {
      const [holders, others] = await Promise.all([
        db.select({ address: holdings.owner }).from(holdings).where(and(eq(holdings.contract, here.contract), eq(holdings.tokenId, here.tokenId), gt(holdings.amount, 0), ne(holdings.owner, a.fromAddr))).limit(500),
        db
          .selectDistinct({ address: offers.bidder })
          .from(offers)
          .where(and(eq(offers.contract, here.contract), eq(offers.tokenId, here.tokenId), live(offers.status, offers.expiresAt), ne(offers.bidder, a.fromAddr), lt(offers.priceMutez, a.priceMutez ?? 0))),
      ]);
      return [
        ...holders.map(({ address }): Notice => ({ address, topic: "offers", key, href, title: `New offer on ${name}`, body: `${tez(a.priceMutez)} was offered.` })),
        ...others.map(({ address }): Notice => ({ address, topic: "offers", key: `outbid:${a.id}`, href, title: `Your offer on ${name} was topped`, body: `Someone offered ${tez(a.priceMutez)}.` })),
      ];
    }
    case "list": {
      const fans = await db.select({ address: likes.address }).from(likes).where(and(eq(likes.contract, here.contract), eq(likes.tokenId, here.tokenId), ne(likes.address, a.fromAddr))).limit(1_000);
      return fans.map(({ address }) => ({ address, topic: "likes", key, href, title: `${name} is for sale`, body: `An item you like was listed for ${tez(a.priceMutez)}.` }));
    }
    case "transfer":
      return a.toAddr ? [{ address: a.toAddr, topic: "sales", key, href, title: `You received ${units}${name}`, body: "It was sent to your wallet." }] : [];
    default:
      return [];
  }
}

/** What partners receive. The same fields as an entry of /v1/activity. */
async function queueWebhooks(db: Db, rows: Row[]) {
  const hooks = await db.select().from(webhooks).where(eq(webhooks.active, true));
  await enqueue(
    db,
    hooks.flatMap((h) =>
      rows
        .filter((r) => h.events.includes(r.a.kind) && (!h.slug || h.slug === r.slug))
        .map(({ a, slug, item }) => ({
          kind: "webhook" as const,
          key: `webhook:${h.id}:${a.id}`,
          payload: {
            webhook: h.id,
            event: {
              id: `activity_${a.id}`,
              type: a.kind,
              createdAt: a.ts.toISOString(),
              data: {
                collection: slug,
                contract: a.contract,
                tokenId: a.tokenId,
                name: item,
                from: a.fromAddr,
                to: a.toAddr,
                amount: a.amount,
                priceMutez: a.priceMutez,
                operation: a.opHash,
                level: a.level,
              },
            },
          },
        })),
    ),
  );
}

/** Price alerts, drop reminders and rent that is ready: things with no event of their own. */
export async function checkAlerts(db: Db, now = new Date()) {
  const open = await db.select().from(alerts).where(eq(alerts.active, true));
  const slugs = [...new Set(open.filter((x) => x.kind !== "drop").map((x) => x.slug))];
  type Price = { slug: string; name: string; tokenId: string; item: string | null; price: string };
  // The lowest live price of every item in the collections somebody watches.
  const prices = slugs.length
    ? rowsOf<Price>(
        await db.execute(sql`
          SELECT c.slug, c.name, l.token_id AS "tokenId", t.name AS item, min(l.price_mutez) AS price
          FROM listings l JOIN collections c ON c.contract = l.contract LEFT JOIN tokens t ON t.contract = l.contract AND t.token_id = l.token_id
          WHERE l.status = 'active' AND (l.expires_at IS NULL OR l.expires_at > now()) AND c.slug IN (${sql.join(slugs.map((s) => sql`${s}`), sql`, `)})
          GROUP BY c.slug, c.name, l.token_id, t.name`),
      )
    : [];
  const floors = new Map<string, Price>();
  for (const p of prices) if (!floors.has(p.slug) || Number(p.price) < Number(floors.get(p.slug)!.price)) floors.set(p.slug, p);
  const soon = new Map((await db.select().from(drops).where(and(eq(drops.active, true), gt(drops.startsAt, new Date(now.getTime() - 3_600_000)), lt(drops.startsAt, new Date(now.getTime() + 15 * 60_000))))).map((d) => [d.slug, d]));

  const fired: { id: number; notice: Notice }[] = [];
  for (const x of open) {
    const add = (title: string, body: string, href: string) =>
      fired.push({ id: x.id, notice: { address: x.address, topic: x.kind === "drop" ? "drops" : "alerts", key: `alert:${x.id}:${now.getTime()}`, title, body, href } });
    if (x.kind === "drop") {
      const d = soon.get(x.slug);
      if (!d) continue;
      const minutes = Math.ceil((d.startsAt.getTime() - now.getTime()) / 60_000);
      add(minutes > 0 ? `${d.name} starts in ${minutes} min` : `${d.name} has started`, `${tez(d.priceMutez)} each, up to ${d.perWallet} per wallet.`, "/drops");
    } else if (x.kind === "price_below") {
      const p = prices.find((r) => r.slug === x.slug && Number(r.tokenId) === x.tokenId);
      if (p && Number(p.price) <= x.priceMutez!) add(`${p.item ?? `#${p.tokenId}`} is at ${tez(p.price)}`, `Your alert was set at ${tez(x.priceMutez)}.`, `/item/${x.slug}/${x.tokenId}`);
    } else {
      const f = floors.get(x.slug);
      if (!f) continue;
      const hit = x.kind === "floor_below" ? Number(f.price) <= x.priceMutez! : Number(f.price) >= x.priceMutez!;
      if (hit) add(`${f.name}: floor is ${tez(f.price)}`, `Your alert was set at ${tez(x.priceMutez)}.`, `/collection/${x.slug}`);
    }
  }
  if (fired.length) {
    await db.transaction(async (tx) => {
      await notify(tx as unknown as Db, fired.map((f) => f.notice));
      await tx.update(alerts).set({ active: false, firedAt: now }).where(inArray(alerts.id, fired.map((f) => f.id)));
    });
  }
  return fired.length + (await rentReady(db));
}

async function rentReady(db: Db) {
  const ready = await db
    .select({ address: rentShares.holder, amount: rentShares.amountMutez, id: rentDistributions.id, contract: rentDistributions.rentContract, period: rentDistributions.period, slug: collections.slug, name: collections.name })
    .from(rentShares)
    .innerJoin(rentDistributions, and(eq(rentDistributions.rentContract, rentShares.rentContract), eq(rentDistributions.id, rentShares.distributionId)))
    .innerJoin(collections, eq(collections.contract, rentDistributions.contract))
    .where(
      and(
        eq(rentDistributions.status, "final"),
        isNull(rentShares.claimedAt),
        gte(rentDistributions.deadline, sql`now()`),
        sql`not exists (select 1 from notifications n where n.address = ${rentShares.holder} and n.key = 'rent:' || ${rentDistributions.rentContract} || ':' || ${rentDistributions.id})`,
      ),
    )
    .limit(500);
  return notify(
    db,
    ready.map((r) => ({ address: r.address, topic: "rent" as const, key: `rent:${r.contract}:${r.id}`, title: `Rent from ${r.name}: ${tez(r.amount)}`, body: `Your share for ${r.period} is ready to collect.`, href: "/profile" })),
  );
}
