// Games, sets, quests and artists: what partners report, and what is shown of it.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { artistFigures, provenance } from "../artists";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { adminLog, apiKeys, collections, itemSets, questAwards, quests } from "../db/schema";
import { isBlocked } from "../moderation";
import { notify } from "../notify/notify";
import { addEvent, addMatch, badgesOf, itemUsage, questView, setEquipped, setView } from "../play";
import { requireAccount } from "./account";
import { address } from "./catalog";

export const SLUG = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "use a-z, 0-9 and -").max(60);
const SCOPE = z.string().regex(/^(matches|quests:[a-z0-9-]{2,40})$/, 'use "matches" or "quests:<name>"');
const items = z.array(z.object({ slug: z.string().max(60), tokenId: z.number().int().nonnegative() })).max(30);
const ref = z.string().min(1).max(100);

/** Only our team. Others are told that there is nothing here. */
export const adminGate = (config: Config) => ({
  preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.account || !config.ADMIN_ADDRESSES.includes(req.account)) return reply.code(404).send({ error: "not found" });
  },
});

export function worldRoutes(app: FastifyInstance, db: Db, config: Config) {
  const adminOnly = adminGate(config);
  const param = (req: FastifyRequest, name: string) => (req.params as Record<string, string>)[name];
  const log = (req: FastifyRequest, action: string, target: string, note = "") => db.insert(adminLog).values({ admin: req.account!, action, target, note });
  /** The address given in ?address=, or the one signed in. */
  const viewer = (req: FastifyRequest) => z.object({ address: address.optional() }).parse(req.query).address ?? req.account;

  /* ----------------------------------------------- Reported by partners */

  const partner = (kind: "matches" | "quests") => ({
    preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
      if (!req.partner || req.partner === "bad") return reply.code(401).send({ error: "send your key in the x-api-key header" });
      if (!req.partner.scopes.some((s) => s.split(":")[0] === kind)) return reply.code(403).send({ error: `this key may not report ${kind}; ask our team to allow it` });
    },
  });
  const keyOf = (req: FastifyRequest) => req.partner as { id: number; scopes: string[] };

  app.post("/v1/partners/matches", partner("matches"), async (req, reply) => {
    const m = z
      .object({
        id: ref,
        game: z.string().trim().min(1).max(60),
        endedAt: z.coerce.date().max(new Date(Date.now() + 300_000), "this match has not ended yet").default(() => new Date()),
        players: z.array(z.object({ address, result: z.enum(["win", "loss", "draw"]), items })).min(1).max(100),
      })
      .parse(req.body);
    return reply.code(201).send(await addMatch(db, keyOf(req).id, m));
  });

  app.put("/v1/partners/equipped", partner("matches"), async (req) => {
    const b = z.object({ address, items }).parse(req.body);
    return setEquipped(db, keyOf(req).id, b.address, b.items);
  });

  app.post("/v1/partners/events", partner("quests"), async (req, reply) => {
    const e = z.object({ id: ref, address, event: z.string().regex(/^[a-z0-9-]+\.[a-z0-9-]+$/, "use <name>.<event>").max(80) }).parse(req.body);
    if (!keyOf(req).scopes.includes(`quests:${e.event.split(".")[0]}`)) return reply.code(403).send({ error: "this key may not report events of that name" });
    return reply.code(201).send({ counted: await addEvent(db, keyOf(req).id, e) });
  });

  /* ------------------------------------------------------------- Reading */

  const tokenOf = (req: FastifyRequest) => z.object({ slug: z.string(), id: z.coerce.number().int().nonnegative() }).parse(req.params);
  app.get("/v1/items/:slug/:id/usage", async (req, reply) => {
    const { slug, id } = tokenOf(req);
    return (await itemUsage(db, slug, id)) ?? reply.code(404).send({ error: "not a game item" });
  });
  app.get("/v1/items/:slug/:id/provenance", async (req, reply) => {
    const { slug, id } = tokenOf(req);
    return (await provenance(db, slug, id)) ?? reply.code(404).send({ error: "not found" });
  });
  app.get("/v1/accounts/:address/artist", async (req) => artistFigures(db, address.parse(param(req, "address"))));
  app.get("/v1/accounts/:address/badges", async (req) => ({ badges: await badgesOf(db, address.parse(param(req, "address"))) }));

  app.get("/v1/sets", async (req) => {
    const { collection } = z.object({ collection: z.string().max(60).optional() }).parse(req.query);
    const who = viewer(req);
    const rows = await db
      .select({ s: itemSets })
      .from(itemSets)
      .innerJoin(collections, eq(collections.slug, itemSets.collection))
      .where(and(eq(collections.moderation, "ok"), collection ? eq(itemSets.collection, collection) : undefined))
      .orderBy(desc(itemSets.createdAt))
      .limit(50);
    return { sets: await Promise.all(rows.map((r) => setView(db, r.s, who))) };
  });

  app.get("/v1/quests", async (req) => {
    const who = viewer(req);
    const rows = await db.select().from(quests).where(sql`${quests.startsAt} <= now()`).orderBy(quests.createdAt).limit(50);
    return { quests: await Promise.all(rows.map((q) => questView(db, q, who))) };
  });

  app.post("/v1/me/quests/:slug/claim", { preHandler: requireAccount }, async (req, reply) => {
    const me = req.account!;
    const [q] = await db.select().from(quests).where(eq(quests.slug, param(req, "slug")));
    if (!q || q.startsAt > new Date()) return reply.code(404).send({ error: "not found" });
    if (await isBlocked(db, me)) return reply.code(403).send({ error: "This address may not use Terrastra." });
    const view = await questView(db, q, me);
    if (view.awardedAt) return { badge: q.badge };
    if (q.endsAt && q.endsAt.getTime() + 7 * 86_400_000 < Date.now()) return reply.code(409).send({ error: "This quest is over." });
    if (!view.complete) return reply.code(409).send({ error: "Some steps are not done yet." });
    await db.insert(questAwards).values({ quest: q.slug, address: me }).onConflictDoNothing();
    await notify(db, [{ address: me, topic: "account", key: `quest:${q.slug}`, href: `/profile/${me}`, title: `New badge: ${q.badge}`, body: `You completed ${q.name}.` }]);
    return { badge: q.badge };
  });

  /* -------------------------------------------------------------- Admins */

  app.get("/v1/admin/keys", adminOnly, async () => ({
    keys: await db.select({ id: apiKeys.id, address: apiKeys.address, name: apiKeys.name, prefix: apiKeys.prefix, scopes: apiKeys.scopes, dailyQuota: apiKeys.dailyQuota, createdAt: apiKeys.createdAt }).from(apiKeys).where(isNull(apiKeys.revokedAt)).orderBy(desc(apiKeys.id)).limit(200),
  }));

  app.put("/v1/admin/keys/:id", adminOnly, async (req, reply) => {
    const id = z.coerce.number().int().parse(param(req, "id"));
    const b = z.object({ scopes: z.array(SCOPE).max(5), dailyQuota: z.number().int().min(1).max(10_000_000) }).parse(req.body);
    const [k] = await db.update(apiKeys).set(b).where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt))).returning();
    if (!k) return reply.code(404).send({ error: "not found" });
    await log(req, "key_rights", `${k.name} (${k.prefix}…)`, b.scopes.join(", ") || "none");
    return { ok: true };
  });

  app.put("/v1/admin/sets/:slug", adminOnly, async (req, reply) => {
    const slug = SLUG.parse(param(req, "slug"));
    const b = z
      .object({
        name: z.string().trim().min(2).max(80),
        blurb: z.string().trim().max(500).default(""),
        collection: z.string().max(60),
        endsAt: z.coerce.date().nullish().transform((d) => d ?? null),
        pieces: z
          .array(
            z
              .object({ name: z.string().trim().min(1).max(60), traits: z.record(z.string().max(60), z.string().max(60)).optional(), tokenIds: z.array(z.number().int().nonnegative()).max(200).optional() })
              .refine((p) => Object.keys(p.traits ?? {}).length > 0 || (p.tokenIds?.length ?? 0) > 0, "a piece needs traits or token numbers"),
          )
          .min(2)
          .max(40),
      })
      .parse(req.body);
    const [c] = await db.select().from(collections).where(eq(collections.slug, b.collection));
    if (!c) return reply.code(404).send({ error: "There is no such collection." });
    await db.insert(itemSets).values({ slug, ...b }).onConflictDoUpdate({ target: itemSets.slug, set: b });
    const [saved] = await db.select().from(itemSets).where(eq(itemSets.slug, slug));
    const empty = (await setView(db, saved, null)).pieces.filter((p) => !p.supply).map((p) => p.name);
    await log(req, "save_set", slug);
    return { slug, empty };
  });
  app.delete("/v1/admin/sets/:slug", adminOnly, async (req) => {
    await db.delete(itemSets).where(eq(itemSets.slug, param(req, "slug")));
    await log(req, "remove_set", param(req, "slug"));
    return { ok: true };
  });

  const count = z.number().int().min(1).max(1_000);
  const category = z.enum(["estate", "games", "art"]).optional();
  const step = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal(["buy", "sell", "mint", "hold"]), count, category }),
    z.object({ kind: z.literal("set"), set: SLUG }),
    z.object({ kind: z.literal("play"), count }),
    z.object({ kind: z.literal("event"), event: z.string().regex(/^[a-z0-9-]+\.[a-z0-9-]+$/, "use <name>.<event>").max(80), count, label: z.string().trim().min(3).max(120) }),
  ]);
  app.get("/v1/admin/quests", adminOnly, async () => ({ quests: await db.select().from(quests).orderBy(desc(quests.createdAt)) }));
  app.put("/v1/admin/quests/:slug", adminOnly, async (req) => {
    const slug = SLUG.parse(param(req, "slug"));
    const b = z
      .object({
        name: z.string().trim().min(2).max(80),
        blurb: z.string().trim().max(500).default(""),
        badge: z.string().trim().min(2).max(40),
        startsAt: z.coerce.date().optional(),
        endsAt: z.coerce.date().nullish().transform((d) => d ?? null),
        steps: z.array(step).min(1).max(8),
      })
      .parse(req.body);
    await db.insert(quests).values({ slug, ...b }).onConflictDoUpdate({ target: quests.slug, set: b });
    await log(req, "save_quest", slug);
    return { slug };
  });
  app.delete("/v1/admin/quests/:slug", adminOnly, async (req) => {
    await db.delete(quests).where(eq(quests.slug, param(req, "slug")));
    await log(req, "remove_quest", param(req, "slug"));
    return { ok: true };
  });
}
