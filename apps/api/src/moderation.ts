// What our team can decide: verify, delist, hide, ban. Each decision is logged.

import { and, eq, inArray, sql } from "drizzle-orm";
import { rowsOf, type Db } from "./db/client";
import { adminLog, apiKeys, blockedAddresses, collections, media, profiles, sessions, tokens, webhooks, type CaseTarget } from "./db/schema";

export const ACTIONS = ["verify", "unverify", "delist", "hide", "restore", "block_file", "unblock_file", "ban", "unban"] as const;
export type Action = (typeof ACTIONS)[number];

export const targetKey = (t: CaseTarget) => (t.address ? t.address : t.tokenId == null ? t.slug! : `${t.slug}:${t.tokenId}`);

export const isBlocked = async (db: Db, address: string) =>
  (await db.select({ a: blockedAddresses.address }).from(blockedAddresses).where(eq(blockedAddresses.address, address))).length > 0;

/** A decision that cannot be carried out, in words for the admin. */
export class CannotDo extends Error {
  statusCode = 422;
}

/** End everything a blocked address has open here. */
async function shutOut(db: Db, addresses: string[]) {
  if (!addresses.length) return;
  await db.delete(sessions).where(inArray(sessions.address, addresses));
  await db.update(apiKeys).set({ revokedAt: new Date() }).where(and(inArray(apiKeys.address, addresses), sql`${apiKeys.revokedAt} IS NULL`));
  await db.update(webhooks).set({ active: false }).where(inArray(webhooks.address, addresses));
}

async function find(db: Db, t: CaseTarget) {
  const [c] = await db.select().from(collections).where(eq(collections.slug, t.slug ?? ""));
  if (!c) throw new CannotDo("This needs a collection or an item.");
  if (t.tokenId == null) return { c, token: null };
  const [token] = await db.select().from(tokens).where(and(eq(tokens.contract, c.contract), eq(tokens.tokenId, t.tokenId)));
  if (!token) throw new CannotDo("There is no such item.");
  return { c, token };
}

export async function act(db: Db, admins: string[], admin: string, action: Action, target: CaseTarget, note = "") {
  await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    if (action === "ban" || action === "unban") {
      const { address } = target;
      if (!address) throw new CannotDo("Only an address can be banned.");
      if (action === "ban") {
        if (admins.includes(address)) throw new CannotDo("An admin cannot be banned. Remove the address from ADMIN_ADDRESSES first.");
        await t.insert(blockedAddresses).values({ address, source: "admin", reason: note, by: admin }).onConflictDoNothing();
        await shutOut(t, [address]);
      } else {
        const [row] = await t.select().from(blockedAddresses).where(eq(blockedAddresses.address, address));
        if (row?.source === "sanctions") throw new CannotDo("This address is on a sanctions list. It is unblocked when the list drops it.");
        await t.delete(blockedAddresses).where(eq(blockedAddresses.address, address));
      }
    } else if (action === "verify" || action === "unverify") {
      const on = action === "verify";
      if (target.address) {
        const verifiedAt = on ? new Date() : null;
        await t.insert(profiles).values({ address: target.address, verifiedAt }).onConflictDoUpdate({ target: profiles.address, set: { verifiedAt } });
      } else {
        const { c, token } = await find(t, target);
        if (token) throw new CannotDo("Verify the collection or its creator, not one item.");
        await t.update(collections).set({ verified: on }).where(eq(collections.slug, c.slug));
      }
    } else if (action === "block_file" || action === "unblock_file") {
      const { token } = await find(t, target);
      const cids = [token?.artifactUri, token?.media].flatMap((u) => (u?.startsWith("ipfs://") ? [u.slice(7).split("/")[0]] : []));
      const done = cids.length ? await t.update(media).set({ status: action === "block_file" ? "blocked" : "ok" }).where(inArray(media.cid, cids)).returning({ cid: media.cid }) : [];
      if (!done.length) throw new CannotDo("This item's file was not uploaded here, so there is nothing to block. Hide the item instead.");
    } else {
      const { c, token } = await find(t, target);
      const set = { moderation: action === "restore" ? ("ok" as const) : action === "hide" ? ("hidden" as const) : ("delisted" as const) };
      if (token) await t.update(tokens).set(set).where(and(eq(tokens.contract, c.contract), eq(tokens.tokenId, token.tokenId)));
      else await t.update(collections).set(set).where(eq(collections.slug, c.slug));
    }
    await t.insert(adminLog).values({ admin, action, target: targetKey(target), note });
  });
}

/* -------------------------------------------------------------- Sanctions */

const TEZOS_ADDRESS = /\b(?:tz[1-4]|KT1)[1-9A-HJ-NP-Za-km-z]{33}\b/g;

/**
 * Block the Tezos addresses that the given lists name, whatever the files look
 * like. All lists must load, or nothing changes; and a list that suddenly names
 * nobody keeps the old blocks, because it is more likely broken than empty.
 */
export async function refreshSanctions(db: Db, urls: string[], load = async (url: string) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return res.text();
}) {
  if (!urls.length) return null;
  const named = new Map<string, string>();
  for (const url of urls) for (const [address] of (await load(url)).matchAll(TEZOS_ADDRESS)) named.set(address, new URL(url).hostname);
  const old = (await db.select().from(blockedAddresses).where(eq(blockedAddresses.source, "sanctions"))).map((r) => r.address);
  if (!named.size) {
    if (old.length) throw new Error("the sanctions lists name no Tezos address any more; keeping the known ones");
    return 0;
  }
  const gone = old.filter((a) => !named.has(a));
  await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    if (gone.length) await t.delete(blockedAddresses).where(inArray(blockedAddresses.address, gone));
    await t
      .insert(blockedAddresses)
      .values([...named].map(([address, from]) => ({ address, source: "sanctions" as const, reason: `Named by ${from}` })))
      .onConflictDoUpdate({ target: blockedAddresses.address, set: { source: "sanctions" } });
    await shutOut(t, [...named.keys()]);
  });
  return named.size;
}

/* ------------------------------------------------------------- Reputation */

/** Facts about an address that help to judge it. Only reports we upheld count. */
export async function reputation(db: Db, address: string) {
  const [r] = rowsOf<Record<string, string | number | boolean | null>>(
    await db.execute(sql`
      SELECT (SELECT verified_at IS NOT NULL FROM profiles WHERE address = ${address}) AS verified,
             (SELECT count(*)::int FROM collections WHERE creator_addr = ${address} AND verified AND moderation <> 'hidden') AS "verifiedCollections",
             (SELECT first_seen FROM wallets WHERE address = ${address}) AS "firstSeen",
             (SELECT min(ts) FROM activity WHERE from_addr = ${address} OR to_addr = ${address}) AS "activeHereSince",
             (SELECT count(*)::int FROM activity WHERE kind = 'sale' AND NOT excluded AND from_addr = ${address}) AS sold,
             (SELECT count(*)::int FROM activity WHERE kind = 'sale' AND NOT excluded AND to_addr = ${address}) AS bought,
             (SELECT count(DISTINCT CASE WHEN from_addr = ${address} THEN to_addr ELSE from_addr END)::int FROM activity
                WHERE kind = 'sale' AND NOT excluded AND (from_addr = ${address} OR to_addr = ${address})) AS partners,
             (SELECT count(*)::int FROM tokens WHERE creator = ${address} AND moderation <> 'hidden') AS created,
             (SELECT count(*)::int FROM activity WHERE kind = 'sale' AND excluded AND (from_addr = ${address} OR to_addr = ${address})) AS "excludedSales",
             (SELECT count(*)::int FROM cases WHERE kind = 'report' AND status = 'upheld' AND target->>'address' = ${address}) AS "upheldReports",
             EXISTS (SELECT 1 FROM blocked_addresses WHERE address = ${address}) AS blocked`),
  );
  const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
  return { ...r, verified: r.verified === true, firstSeen: iso(r.firstSeen), activeHereSince: iso(r.activeHereSince) };
}
