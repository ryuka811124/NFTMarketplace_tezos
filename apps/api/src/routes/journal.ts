// Articles written by our team, and the calendar of drops.

import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, arrayContains, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { listDrops } from "../catalog";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { adminLog, ARTICLE_KINDS, articles } from "../db/schema";
import { adminGate, SLUG } from "./worlds";

const out = sql`${articles.publishedAt} <= now()`;
const { body: _body, ...listed } = { slug: articles.slug, kind: articles.kind, title: articles.title, summary: articles.summary, cover: articles.cover, author: articles.author, collections: articles.collections, publishedAt: articles.publishedAt, body: articles.body };

/** Text in an .ics file: escaped, and folded at 75 bytes (RFC 5545). */
function line(name: string, text: string) {
  const all = `${name}:${text.replace(/([\\;,])/g, "\\$1").replace(/\r?\n/g, "\\n")}`;
  const parts = [""];
  for (const ch of all) {
    if (Buffer.byteLength(parts.at(-1)! + ch) > (parts.length === 1 ? 75 : 74)) parts.push("");
    parts[parts.length - 1] += ch;
  }
  return parts.join("\r\n ");
}
const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, "");

export function journalRoutes(app: FastifyInstance, db: Db, config: Config) {
  const adminOnly = adminGate(config);
  const slugOf = (req: FastifyRequest) => (req.params as { slug: string }).slug;
  const isAdmin = (req: FastifyRequest) => !!req.account && config.ADMIN_ADDRESSES.includes(req.account);

  app.get("/v1/articles", async (req) => {
    const q = z.object({ kind: z.enum(ARTICLE_KINDS).optional(), collection: z.string().max(60).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(req.query);
    return {
      articles: await db
        .select(listed)
        .from(articles)
        .where(and(out, q.kind && eq(articles.kind, q.kind), q.collection ? arrayContains(articles.collections, [q.collection]) : undefined))
        .orderBy(desc(articles.publishedAt))
        .limit(q.limit),
    };
  });

  app.get("/v1/articles/:slug", async (req, reply) => {
    const [a] = await db.select().from(articles).where(and(eq(articles.slug, slugOf(req)), isAdmin(req) ? undefined : out));
    return a ? { article: a } : reply.code(404).send({ error: "not found" });
  });

  app.get("/v1/drops.ics", async (_req, reply) => {
    const now = new Date();
    const drops = (await listDrops(db)).filter((d) => d.startsInSec > -86_400);
    const site = config.SITE_URL.replace(/\/$/, "");
    const events = drops.flatMap((d) => {
      const start = new Date(now.getTime() + d.startsInSec * 1000);
      start.setUTCSeconds(0, 0);
      return ["BEGIN:VEVENT", line("UID", `drop-${d.slug}@terrastra`), `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(start)}`, "DURATION:PT1H", line("SUMMARY", `${d.name} by ${d.creator}`), line("DESCRIPTION", `${d.blurb}\n${d.supply} at ${d.price} tez each.`), `URL:${site}/drops`, "END:VEVENT"];
    });
    return reply
      .header("content-type", "text/calendar; charset=utf-8")
      .header("content-disposition", 'inline; filename="terrastra-drops.ics"')
      .send(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Terrastra//Drops//EN", "X-WR-CALNAME:Terrastra drops", ...events, "END:VCALENDAR", ""].join("\r\n"));
  });

  /* -------------------------------------------------------------- Admins */

  app.get("/v1/admin/articles", adminOnly, async () => ({ articles: await db.select({ ...listed, updatedAt: articles.updatedAt }).from(articles).orderBy(desc(articles.updatedAt)).limit(200) }));

  app.put("/v1/admin/articles/:slug", adminOnly, async (req) => {
    const slug = SLUG.parse(slugOf(req));
    const b = z
      .object({
        kind: z.enum(ARTICLE_KINDS),
        title: z.string().trim().min(3).max(140),
        summary: z.string().trim().max(300).default(""),
        body: z.string().trim().min(1).max(100_000),
        cover: z.string().trim().max(300).default(""),
        author: z.string().trim().min(2).max(80),
        collections: z.array(z.string().max(60)).max(10).default([]),
        publishedAt: z.coerce.date().nullable(),
      })
      .parse(req.body);
    const values = { ...b, updatedAt: new Date() };
    await db.insert(articles).values({ slug, ...values }).onConflictDoUpdate({ target: articles.slug, set: values });
    await db.insert(adminLog).values({ admin: req.account!, action: b.publishedAt ? "publish_article" : "save_article", target: slug, note: b.title });
    return { slug };
  });

  app.delete("/v1/admin/articles/:slug", adminOnly, async (req) => {
    await db.delete(articles).where(eq(articles.slug, slugOf(req)));
    await db.insert(adminLog).values({ admin: req.account!, action: "remove_article", target: slugOf(req) });
    return { ok: true };
  });
}
