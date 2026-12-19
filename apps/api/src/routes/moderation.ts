import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Config } from "../config";
import { rowsOf, type Db } from "../db/client";
import { activity, adminLog, blockedAddresses, cases, collections, tokens, type CaseTarget } from "../db/schema";
import { ACTIONS, act, isBlocked, reputation, targetKey } from "../moderation";
import { notify } from "../notify/notify";
import { recountDays } from "../wash";
import { requireAccount } from "./account";
import { address } from "./catalog";

const Target = z.union([z.object({ address }).strict(), z.object({ slug: z.string().max(80), tokenId: z.number().int().nonnegative().optional() }).strict()]);
const links = z.array(z.string().url().startsWith("https://").max(300)).max(5).default([]);
const text = z.string().trim().max(2_000);
const limited = (max: number) => ({ preHandler: requireAccount, config: { rateLimit: { max, timeWindow: "1 hour" } } });

const REASONS = ["stolen", "copyright", "scam", "offensive", "other"] as const;

/** The target in words, and where it is on the site. */
async function describe(db: Db, t: CaseTarget) {
  if (t.address) return { name: t.address, href: `/profile/${t.address}` };
  const [c] = await db.select({ name: collections.name, contract: collections.contract, creator: collections.creatorAddr }).from(collections).where(eq(collections.slug, t.slug!));
  if (!c) return null;
  if (t.tokenId == null) return { name: c.name, href: `/collection/${t.slug}`, creator: c.creator };
  const [item] = await db.select({ name: tokens.name }).from(tokens).where(and(eq(tokens.contract, c.contract), eq(tokens.tokenId, t.tokenId)));
  return item ? { name: item.name, href: `/item/${t.slug}/${t.tokenId}`, creator: c.creator } : null;
}

export function moderationRoutes(app: FastifyInstance, db: Db, config: Config) {
  const admins = config.ADMIN_ADDRESSES;

  /* ------------------------------------------------------------ Everyone */

  app.get("/v1/accounts/:address/reputation", async (req) => reputation(db, address.parse((req.params as { address: string }).address)));

  /** Asked before a wallet signs a trade. */
  app.get("/v1/accounts/:address/screen", async (req) => ({ blocked: await isBlocked(db, address.parse((req.params as { address: string }).address)) }));

  const open = async (reply: FastifyReply, row: Pick<typeof cases.$inferInsert, "openedBy" | "reason" | "details" | "links"> & { kind: "report" | "verify"; target: CaseTarget }) => {
    const about = await describe(db, row.target);
    if (!about) return reply.code(404).send({ error: "not found" });
    const [added] = await db.insert(cases).values({ ...row, targetKey: targetKey(row.target) }).onConflictDoNothing().returning({ id: cases.id });
    if (!added) return reply.code(409).send({ error: row.kind === "report" ? "You reported this already. Our team will look at it." : "Your request is open already." });
    const title = row.kind === "report" ? `New report: ${about.name}` : `Verification asked for: ${about.name}`;
    await notify(db, admins.map((a) => ({ address: a, topic: "account" as const, key: `case:${added.id}`, href: "/admin", title, body: row.reason })));
    return reply.code(201).send({ id: added.id });
  };

  app.post("/v1/reports", limited(20), async (req, reply) => {
    const b = z.object({ target: Target, reason: z.enum(REASONS), details: text.default(""), links }).parse(req.body);
    return open(reply, { kind: "report", openedBy: req.account!, ...b });
  });

  /** Ask for a verified badge: for oneself, or for a collection one created. */
  app.post("/v1/me/verification", limited(10), async (req, reply) => {
    const b = z.object({ slug: z.string().max(80).optional(), details: text.min(20, "tell us a little more"), links }).parse(req.body);
    if (b.slug) {
      const [c] = await db.select().from(collections).where(eq(collections.slug, b.slug));
      if (c?.creatorAddr !== req.account) return reply.code(403).send({ error: "Only the creator of a collection can ask for its badge." });
    }
    return open(reply, { kind: "verify", openedBy: req.account!, target: b.slug ? { slug: b.slug } : { address: req.account! }, reason: "badge", details: b.details, links: b.links });
  });

  app.get("/v1/me/cases", { preHandler: requireAccount }, async (req) => ({
    cases: await db
      .select({ id: cases.id, kind: cases.kind, target: cases.target, reason: cases.reason, status: cases.status, note: cases.note, at: cases.createdAt })
      .from(cases)
      .where(eq(cases.openedBy, req.account!))
      .orderBy(desc(cases.id))
      .limit(50),
  }));

  /* -------------------------------------------------------------- Admins */

  const adminOnly = {
    preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
      // Strangers are not told that the page exists.
      if (!req.account || !admins.includes(req.account)) return reply.code(404).send({ error: "not found" });
    },
  };

  app.get("/v1/admin/cases", adminOnly, async (req) => {
    const q = z.object({ status: z.enum(["open", "upheld", "rejected"]).default("open"), kind: z.enum(["report", "verify", "issuer"]).optional() }).parse(req.query);
    const rows = await db
      .select()
      .from(cases)
      .where(and(eq(cases.status, q.status), q.kind && eq(cases.kind, q.kind)))
      .orderBy(q.status === "open" ? cases.id : desc(cases.id))
      .limit(100);
    return {
      cases: await Promise.all(
        rows.map(async (r) => ({ ...r, about: r.kind === "issuer" ? { name: String(r.data?.name), href: "/create?type=estate" } : await describe(db, r.target), others: rows.filter((x) => x.id !== r.id && x.kind === r.kind && x.targetKey === r.targetKey).length })),
      ),
    };
  });

  /** Close a case. `actions` are carried out on its target first. */
  app.post("/v1/admin/cases/:id", adminOnly, async (req, reply) => {
    const id = z.coerce.number().int().parse((req.params as { id: string }).id);
    const b = z.object({ decision: z.enum(["upheld", "rejected"]), actions: z.array(z.enum(ACTIONS)).max(4).default([]), note: text.default("") }).parse(req.body);
    const [row] = await db.select().from(cases).where(and(eq(cases.id, id), eq(cases.status, "open")));
    if (!row) return reply.code(404).send({ error: "This case is closed already." });
    if (b.decision === "upheld") {
      if (row.kind === "verify") await act(db, admins, req.account!, "verify", row.target, b.note);
      for (const a of b.actions) await act(db, admins, req.account!, a, row.target, b.note);
    }
    // Other open reports about the same thing get the same answer.
    const closed = await db
      .update(cases)
      .set({ status: b.decision, note: b.note || null, closedBy: req.account!, closedAt: new Date() })
      .where(and(eq(cases.status, "open"), eq(cases.kind, row.kind), eq(cases.targetKey, row.targetKey)))
      .returning({ id: cases.id, openedBy: cases.openedBy });
    const about = row.kind === "issuer" ? { name: String(row.data?.name), href: "/settings" } : await describe(db, row.target);
    const title =
      row.kind === "issuer"
        ? b.decision === "upheld" ? `${about?.name}: we want to go on with your property` : `${about?.name}: we cannot take this property`
        : row.kind === "verify"
        ? b.decision === "upheld" ? `${row.target.address ? "Your account" : about?.name} is verified` : "Your request for a badge was turned down"
        : b.decision === "upheld" ? "We acted on your report" : "We looked at your report and took no action";
    await notify(db, closed.map((c) => ({ address: c.openedBy, topic: "account" as const, key: `case-closed:${c.id}`, href: row.kind === "verify" ? (about?.href ?? "/settings") : "/settings", title, body: row.kind === "report" ? (about?.name ?? "") : b.note })));
    return { closed: closed.length };
  });

  app.post("/v1/admin/actions", adminOnly, async (req) => {
    const b = z.object({ action: z.enum(ACTIONS), target: Target, note: text.default("") }).parse(req.body);
    await act(db, admins, req.account!, b.action, b.target, b.note);
    return { ok: true };
  });

  app.get("/v1/admin/flags", adminOnly, async () => {
    const rows = rowsOf<Record<string, string | number | boolean | null>>(
      await db.execute(sql`SELECT a.id, a.ts AS at, c.slug, a.token_id AS "tokenId", coalesce(t.name, '#' || a.token_id) AS name, a.from_addr AS "from", a.to_addr AS "to",
          a.price_mutez / 1e6 AS price, a.amount, a.flag, a.excluded, a.reviewed_by AS "reviewedBy"
        FROM activity a JOIN collections c ON c.contract = a.contract LEFT JOIN tokens t ON t.contract = a.contract AND t.token_id = a.token_id
        WHERE a.flag IS NOT NULL ORDER BY (a.reviewed_by IS NULL) DESC, a.id DESC LIMIT 200`),
    );
    return { flags: rows.map((r) => ({ ...r, id: Number(r.id), tokenId: Number(r.tokenId), price: Number(r.price) })) };
  });

  app.post("/v1/admin/flags/:id", adminOnly, async (req, reply) => {
    const id = z.coerce.number().int().parse((req.params as { id: string }).id);
    const { excluded } = z.object({ excluded: z.boolean() }).parse(req.body);
    const [sale] = await db.update(activity).set({ excluded, reviewedBy: req.account! }).where(and(eq(activity.id, id), eq(activity.kind, "sale"), sql`${activity.flag} IS NOT NULL`)).returning();
    if (!sale) return reply.code(404).send({ error: "not found" });
    await recountDays(db, [{ contract: sale.contract, day: sale.ts.toISOString().slice(0, 10) }]);
    await db.insert(adminLog).values({ admin: req.account!, action: excluded ? "exclude_sale" : "count_sale", target: `sale ${id}` });
    return { ok: true };
  });

  app.get("/v1/admin/blocked", adminOnly, async () => ({ blocked: await db.select().from(blockedAddresses).orderBy(desc(blockedAddresses.createdAt)).limit(500) }));
  app.get("/v1/admin/log", adminOnly, async () => ({ log: await db.select().from(adminLog).orderBy(desc(adminLog.id)).limit(200) }));
}
