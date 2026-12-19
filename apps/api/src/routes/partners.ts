// API keys and webhooks for partners: games, portfolio trackers, bots.

import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { apiKeys, apiUsage, collections, webhooks } from "../db/schema";
import { enqueue } from "../jobs";
import { newWebhookSecret } from "../notify/channels";
import type { Secrets } from "../secret";
import { requireAccount } from "./account";

declare module "fastify" {
  interface FastifyRequest {
    /** The partner key used, "bad" for one we do not know, or null for none. */
    partner: { id: number; quota: number; scopes: string[] } | "bad" | null;
  }
}

const KEY = /^tsk_[\w-]{43}$/;
const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const today = () => new Date().toISOString().slice(0, 10);
export const WEBHOOK_EVENTS = ["sale", "list", "offer", "transfer", "mint"] as const;

/** Must be registered before the rate limiter, which counts keys and visitors apart. */
export function partnerKeys(app: FastifyInstance, db: Db) {
  app.decorateRequest("partner", null);
  app.addHook("onRequest", async (req) => {
    const given = req.headers["x-api-key"];
    if (given === undefined) return;
    req.partner = "bad";
    if (typeof given !== "string" || !KEY.test(given)) return;
    const [k] = await db.select({ id: apiKeys.id, quota: apiKeys.dailyQuota, scopes: apiKeys.scopes }).from(apiKeys).where(and(eq(apiKeys.keyHash, hash(given)), isNull(apiKeys.revokedAt)));
    if (k) req.partner = k;
  });
  app.addHook("preHandler", async (req, reply) => {
    if (!req.partner) return;
    if (req.partner === "bad") return reply.code(401).send({ error: "unknown or revoked API key" });
    const [{ requests }] = await db
      .insert(apiUsage)
      .values({ keyId: req.partner.id, day: today(), requests: 1 })
      .onConflictDoUpdate({ target: [apiUsage.keyId, apiUsage.day], set: { requests: sql`${apiUsage.requests} + 1` } })
      .returning();
    reply.header("x-quota-limit", req.partner.quota).header("x-quota-remaining", Math.max(0, req.partner.quota - requests));
    if (requests > req.partner.quota) return reply.code(429).send({ error: "daily quota used up; it starts again at 00:00 UTC" });
  });
}

export function partnerRoutes(app: FastifyInstance, db: Db, config: Config, secrets: Secrets) {
  const signedIn = { preHandler: requireAccount };
  const id = (params: unknown) => z.object({ id: z.coerce.number().int() }).parse(params).id;

  app.get("/v1/me/api-keys", signedIn, async (req) => {
    const rows = await db
      .select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, dailyQuota: apiKeys.dailyQuota, scopes: apiKeys.scopes, createdAt: apiKeys.createdAt, usedToday: sql<number>`coalesce(${apiUsage.requests}, 0)` })
      .from(apiKeys)
      .leftJoin(apiUsage, and(eq(apiUsage.keyId, apiKeys.id), eq(apiUsage.day, today())))
      .where(and(eq(apiKeys.address, req.account!), isNull(apiKeys.revokedAt)))
      .orderBy(desc(apiKeys.id));
    return { keys: rows };
  });

  /** The key is in this answer and nowhere else. */
  app.post("/v1/me/api-keys", signedIn, async (req, reply) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(req.body);
    const [{ n }] = await db.select({ n: count() }).from(apiKeys).where(and(eq(apiKeys.address, req.account!), isNull(apiKeys.revokedAt)));
    if (n >= 5) return reply.code(409).send({ error: "You have 5 keys. Revoke one first." });
    const key = `tsk_${randomBytes(32).toString("base64url")}`;
    const [row] = await db.insert(apiKeys).values({ address: req.account!, name, keyHash: hash(key), prefix: key.slice(0, 10), dailyQuota: config.API_KEY_DAILY_QUOTA }).returning();
    return reply.code(201).send({ id: row.id, name, key, dailyQuota: row.dailyQuota });
  });

  app.delete("/v1/me/api-keys/:id", signedIn, async (req) => {
    await db.update(apiKeys).set({ revokedAt: new Date() }).where(and(eq(apiKeys.id, id(req.params)), eq(apiKeys.address, req.account!)));
    return { ok: true };
  });

  const shown = (w: typeof webhooks.$inferSelect) => ({ id: w.id, url: w.url, events: w.events, slug: w.slug, active: w.active, failures: w.failures, lastStatus: w.lastStatus, createdAt: w.createdAt });
  const mine = (req: { params: unknown; account: string | null }) => and(eq(webhooks.id, id(req.params)), eq(webhooks.address, req.account!));

  app.get("/v1/me/webhooks", signedIn, async (req) => ({
    webhooks: (await db.select().from(webhooks).where(eq(webhooks.address, req.account!)).orderBy(desc(webhooks.id))).map(shown),
  }));

  /** The signing secret is in this answer and nowhere else. */
  app.post("/v1/me/webhooks", signedIn, async (req, reply) => {
    const w = z
      .object({ url: z.url().max(500), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1), slug: z.string().max(100).nullish() })
      .parse(req.body);
    if (!w.url.startsWith("https://") && !config.WEBHOOKS_ALLOW_PRIVATE) return reply.code(400).send({ error: "the address must start with https://" });
    if (w.slug && !(await db.select({ x: collections.slug }).from(collections).where(eq(collections.slug, w.slug))).length) return reply.code(404).send({ error: "collection not found" });
    const [{ n }] = await db.select({ n: count() }).from(webhooks).where(eq(webhooks.address, req.account!));
    if (n >= 10) return reply.code(409).send({ error: "You have 10 webhooks. Delete one first." });
    const secret = newWebhookSecret();
    const [row] = await db
      .insert(webhooks)
      .values({ address: req.account!, url: w.url, events: [...new Set(w.events)], slug: w.slug ?? null, secret: secrets.seal("webhooks", Buffer.from(secret)).toString("base64") })
      .returning();
    return reply.code(201).send({ ...shown(row), secret });
  });

  app.delete("/v1/me/webhooks/:id", signedIn, async (req) => {
    await db.delete(webhooks).where(mine(req));
    return { ok: true };
  });

  /** Send a test event, and switch the webhook on again if it was off. */
  app.post("/v1/me/webhooks/:id/test", { preHandler: requireAccount, config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const [hook] = await db.update(webhooks).set({ active: true, failures: 0 }).where(mine(req)).returning();
    if (!hook) return reply.code(404).send({ error: "webhook not found" });
    await enqueue(db, [{ kind: "webhook", payload: { webhook: hook.id, event: { id: `ping_${Date.now()}`, type: "ping", createdAt: new Date().toISOString(), data: {} } } }]);
    return reply.code(202).send({ queued: true });
  });
}
