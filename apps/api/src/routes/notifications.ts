// The inbox, where else messages go, and price alerts. All of it belongs to
// the signed-in wallet.

import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { and, count, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { alerts, collections, contacts, drops, linkCodes, notifications, pushSubscriptions, tokens, TOPICS } from "../db/schema";
import { channelsReady, hashCode, type SendMail } from "../notify/channels";
import { unreadCount } from "../notify/notify";
import type { Secrets } from "../secret";
import { requireAccount } from "./account";

/** Only the browsers' own push services: the address comes from the visitor. */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w-]+\.notify\.windows\.com|(web|[\w-]+\.push)\.push\.apple\.com|web\.push\.apple\.com)$/;

const AlertInput = z
  .object({
    kind: z.enum(["floor_below", "floor_above", "price_below", "drop"]),
    slug: z.string().min(1).max(100),
    tokenId: z.number().int().nonnegative().optional(),
    price: z.number().positive().max(1e9).optional(),
  })
  .refine((a) => a.kind === "drop" || a.price != null, "a price is needed")
  .refine((a) => (a.kind === "price_below") === (a.tokenId != null), "tokenId goes with price_below");

export function notificationRoutes(app: FastifyInstance, db: Db, config: Config, secrets: Secrets, mail: SendMail | null) {
  const ready = channelsReady(config);
  const signedIn = { preHandler: requireAccount };
  const slow = { preHandler: requireAccount, config: { rateLimit: { max: 5, timeWindow: "10 minutes" } } };
  const newCode = async (address: string, kind: "email" | "telegram", target?: string) => {
    const code = randomBytes(20).toString("hex");
    await db.delete(linkCodes).where(and(eq(linkCodes.address, address), eq(linkCodes.kind, kind)));
    await db.insert(linkCodes).values({ codeHash: hashCode(code), address, kind, target, expiresAt: new Date(Date.now() + 3_600_000) });
    return code;
  };

  /* -------------------------------------------------------------- Inbox */

  app.get("/v1/me/notifications", signedIn, async (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), before: z.coerce.number().int().positive().optional() }).parse(req.query);
    const rows = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.address, req.account!), q.before ? lt(notifications.id, q.before) : undefined))
      .orderBy(desc(notifications.id))
      .limit(q.limit);
    return {
      unread: await unreadCount(db, req.account!),
      notifications: rows.map((n) => ({ id: n.id, topic: n.topic, title: n.title, body: n.body, href: n.href, read: n.readAt != null, at: n.createdAt })),
      nextBefore: rows.length === q.limit ? rows.at(-1)!.id : null,
    };
  });

  /** Mark some as read, or all of them. */
  app.post("/v1/me/notifications/read", signedIn, async (req) => {
    const { ids } = z.object({ ids: z.array(z.number().int()).max(200).optional() }).parse(req.body ?? {});
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.address, req.account!), isNull(notifications.readAt), ids ? inArray(notifications.id, ids) : undefined));
    return { unread: await unreadCount(db, req.account!) };
  });

  /* ----------------------------------------------------------- Channels */

  app.get("/v1/me/channels", signedIn, async (req) => {
    const me = req.account!;
    const [[c], [{ browsers }], [pending]] = await Promise.all([
      db.select().from(contacts).where(eq(contacts.address, me)),
      db.select({ browsers: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.address, me)),
      db.select().from(linkCodes).where(and(eq(linkCodes.address, me), eq(linkCodes.kind, "email"), gt(linkCodes.expiresAt, new Date()))),
    ]);
    return { available: ready, topics: TOPICS, muted: c?.muted ?? [], email: c?.email ?? null, emailPending: pending?.target ?? null, telegram: !!c?.telegramChat, browsers };
  });

  app.put("/v1/me/channels", signedIn, async (req) => {
    const { muted } = z.object({ muted: z.array(z.enum(TOPICS)) }).parse(req.body);
    await db.insert(contacts).values({ address: req.account!, muted }).onConflictDoUpdate({ target: contacts.address, set: { muted } });
    return { muted };
  });

  app.put("/v1/me/email", slow, async (req, reply) => {
    const { email } = z.object({ email: z.email().max(200) }).parse(req.body);
    if (!mail) return reply.code(503).send({ error: "email is not set up on this server" });
    const code = await newCode(req.account!, "email", email);
    const url = `${config.SITE_URL}/settings?verify=${code}`;
    await mail({ to: email, subject: "Confirm your email for Terrastra", text: `Open this link within an hour to get your Terrastra notifications here:\n\n${url}\n\nIf you did not ask for this, ignore this message.` });
    return { pending: email };
  });

  /** Works without a session: the link may be opened on another device. */
  app.post("/v1/email/verify", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { code } = z.object({ code: z.string().regex(/^[0-9a-f]{40}$/) }).parse(req.body);
    const [link] = await db
      .delete(linkCodes)
      .where(and(eq(linkCodes.codeHash, hashCode(code)), eq(linkCodes.kind, "email"), gt(linkCodes.expiresAt, new Date())))
      .returning();
    if (!link?.target) return reply.code(410).send({ error: "This link has expired or was already used." });
    await db.insert(contacts).values({ address: link.address, email: link.target }).onConflictDoUpdate({ target: contacts.address, set: { email: link.target } });
    return { email: link.target };
  });

  app.delete("/v1/me/email", signedIn, async (req) => {
    await db.update(contacts).set({ email: null }).where(eq(contacts.address, req.account!));
    await db.delete(linkCodes).where(and(eq(linkCodes.address, req.account!), eq(linkCodes.kind, "email")));
    return { ok: true };
  });

  // Mail programs send a form here when someone presses their own Unsubscribe button.
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => done(null, body));
  app.post("/v1/email/unsubscribe", async (req, reply) => {
    const { address, token } = z.object({ address: z.string().max(40), token: z.string().max(100) }).parse(req.query);
    if (!secrets.verify("unsubscribe", address, token)) return reply.code(400).send({ error: "This link is not valid." });
    await db.update(contacts).set({ email: null }).where(eq(contacts.address, address));
    return { ok: true };
  });

  app.post("/v1/me/telegram", slow, async (req, reply) => {
    if (!ready.telegram) return reply.code(503).send({ error: "Telegram is not set up on this server" });
    return { url: `https://t.me/${ready.telegram}?start=${await newCode(req.account!, "telegram")}` };
  });

  app.delete("/v1/me/telegram", signedIn, async (req) => {
    await db.update(contacts).set({ telegramChat: null }).where(eq(contacts.address, req.account!));
    return { ok: true };
  });

  app.post("/v1/me/push", signedIn, async (req, reply) => {
    const s = z.object({ endpoint: z.url().max(1_000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }).parse(req.body);
    const u = new URL(s.endpoint);
    if (u.protocol !== "https:" || u.port || !PUSH_HOSTS.test(u.hostname)) return reply.code(400).send({ error: "unknown push service" });
    const row = { address: req.account!, p256dh: s.keys.p256dh, auth: s.keys.auth };
    await db.insert(pushSubscriptions).values({ endpoint: s.endpoint, ...row }).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: row });
    return { ok: true };
  });

  app.delete("/v1/me/push", signedIn, async (req) => {
    const { endpoint } = z.object({ endpoint: z.string().max(1_000) }).parse(req.body);
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.address, req.account!)));
    return { ok: true };
  });

  /* ------------------------------------------------------------- Alerts */

  const shown = (a: typeof alerts.$inferSelect) => ({
    id: a.id,
    kind: a.kind,
    slug: a.slug,
    tokenId: a.tokenId,
    price: a.priceMutez == null ? null : a.priceMutez / 1e6,
    active: a.active,
    firedAt: a.firedAt,
  });

  app.get("/v1/me/alerts", signedIn, async (req) => {
    const rows = await db.select().from(alerts).where(eq(alerts.address, req.account!)).orderBy(desc(alerts.id));
    return { alerts: rows.map(shown) };
  });

  app.post("/v1/me/alerts", signedIn, async (req, reply) => {
    const a = AlertInput.parse(req.body);
    const me = req.account!;
    const known =
      a.kind === "drop"
        ? await db.select({ x: drops.slug }).from(drops).where(eq(drops.slug, a.slug))
        : a.tokenId == null
          ? await db.select({ x: collections.slug }).from(collections).where(eq(collections.slug, a.slug))
          : await db.select({ x: tokens.name }).from(tokens).innerJoin(collections, eq(collections.contract, tokens.contract)).where(and(eq(collections.slug, a.slug), eq(tokens.tokenId, a.tokenId)));
    if (!known.length) return reply.code(404).send({ error: "there is nothing by that name" });
    const [{ n }] = await db.select({ n: count() }).from(alerts).where(eq(alerts.address, me));
    if (n >= 100) return reply.code(409).send({ error: "You have 100 alerts. Delete some first." });
    const same = and(eq(alerts.address, me), eq(alerts.kind, a.kind), eq(alerts.slug, a.slug), a.tokenId == null ? isNull(alerts.tokenId) : eq(alerts.tokenId, a.tokenId));
    const [row] = await db.transaction(async (tx) => {
      await tx.delete(alerts).where(same); // a new price takes the place of the old one
      return tx
        .insert(alerts)
        .values({ address: me, kind: a.kind, slug: a.slug, tokenId: a.tokenId, priceMutez: a.price == null ? null : Math.round(a.price * 1e6) })
        .returning();
    });
    return reply.code(201).send({ alert: shown(row) });
  });

  app.delete("/v1/me/alerts/:id", signedIn, async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    await db.delete(alerts).where(and(eq(alerts.id, id), eq(alerts.address, req.account!)));
    return { ok: true };
  });
}
