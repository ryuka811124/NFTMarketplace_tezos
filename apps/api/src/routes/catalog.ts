import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { accountOffers, collectionHistory, collectionTraits, getCollection, getItem, highlights, listActivity, listCollections, listDrops, listItems, search, tokenIdsWithTraits } from "../catalog";
import { holderStats, portfolio, portfolioHistory, salePoints, taxCsv } from "../analytics";
import type { Config } from "../config";
import type { Db } from "../db/client";

const category = z.enum(["estate", "games", "art"]);
const bool = z.enum(["true", "false"]).transform((v) => v === "true");
export const csv = z.string().transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean));
const many = z.union([z.string(), z.array(z.string())]).transform((v) => (Array.isArray(v) ? v : [v]));
export const address = z.string().regex(/^(tz[1-4]|KT1)[1-9A-HJ-NP-Za-km-z]{33}$/, "not a Tezos address");

const itemQuery = z.object({
  category: category.optional(),
  collections: csv.optional(),
  /** Exact items, as slug:id. */
  keys: csv.optional(),
  status: z.enum(["all", "listed"]).default("all"),
  sort: z.enum(["low", "high", "rare", "id", "liked", "rec"]).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  /** Repeatable `trait=Type:Value`. */
  trait: many.optional(),
  min: z.coerce.number().nonnegative().optional(),
  max: z.coerce.number().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

function traitsOf(list: string[] | undefined) {
  const out: Record<string, string[]> = {};
  for (const pair of list ?? []) {
    const i = pair.indexOf(":");
    if (i > 0) (out[pair.slice(0, i)] ??= []).push(pair.slice(i + 1));
  }
  return out;
}

async function pageOfItems(db: Db, q: z.infer<typeof itemQuery>, extra: { slugs?: string[]; owner?: string; creator?: string } = {}) {
  const { items, total } = await listItems(db, {
    keys: q.keys,
    slugs: extra.slugs ?? q.collections,
    owner: extra.owner,
    creator: extra.creator,
    category: q.category,
    listed: q.status === "listed",
    sort: q.sort,
    q: q.q,
    traits: traitsOf(q.trait),
    minPrice: q.min,
    maxPrice: q.max,
    limit: q.limit,
    offset: q.offset,
  });
  const next = q.offset + items.length;
  return { items, total, nextOffset: next < total ? next : null };
}

const activityQuery = z.object({
  collection: z.string().optional(),
  /** One or more kinds, comma-separated. */
  kind: csv.pipe(z.array(z.enum(["sale", "list", "offer", "transfer", "mint"]))).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.coerce.number().int().positive().optional(),
});

export function catalogRoutes(app: FastifyInstance, db: Db, config: Config) {
  app.get("/v1/collections", async (req) => {
    const q = z.object({ category: category.optional(), verified: bool.optional() }).parse(req.query);
    return { collections: await listCollections(db, q) };
  });

  app.get("/v1/collections/:slug", async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const collection = await getCollection(db, slug);
    return collection ? { collection } : reply.code(404).send({ error: "collection not found" });
  });

  app.get("/v1/collections/:slug/items", async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!(await getCollection(db, slug))) return reply.code(404).send({ error: "collection not found" });
    return pageOfItems(db, itemQuery.parse(req.query), { slugs: [slug] });
  });

  app.get("/v1/collections/:slug/history", async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(90) }).parse(req.query);
    if (!(await getCollection(db, slug))) return reply.code(404).send({ error: "collection not found" });
    return { history: await collectionHistory(db, slug, days) };
  });

  const days = z.object({ days: z.coerce.number().int().min(1).max(365).default(90) });

  app.get("/v1/collections/:slug/holders", async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!(await getCollection(db, slug))) return reply.code(404).send({ error: "collection not found" });
    return holderStats(db, slug);
  });

  app.get("/v1/collections/:slug/sales", async (req) => {
    const { slug } = req.params as { slug: string };
    return { sales: await salePoints(db, slug, days.parse(req.query).days) };
  });

  app.get("/v1/collections/:slug/traits", async (req) => {
    const { slug } = req.params as { slug: string };
    return { traits: await collectionTraits(db, slug) };
  });

  app.get("/v1/collections/:slug/token-ids", async (req) => {
    const { slug } = req.params as { slug: string };
    const { trait } = z.object({ trait: many }).parse(req.query);
    return tokenIdsWithTraits(db, slug, traitsOf(trait));
  });

  app.get("/v1/highlights", async (req) => {
    const { per } = z.object({ per: z.coerce.number().int().min(1).max(10).default(4) }).parse(req.query);
    return { items: await highlights(db, per) };
  });

  app.get("/v1/items", async (req) => pageOfItems(db, itemQuery.parse(req.query)));

  app.get("/v1/items/:slug/:id", async (req, reply) => {
    const p = z.object({ slug: z.string(), id: z.coerce.number().int().nonnegative() }).parse(req.params);
    const found = await getItem(db, p.slug, p.id);
    if (!found) return reply.code(404).send({ error: "item not found" });
    const { activity } = await listActivity(db, { contract: found.contract, tokenId: p.id, limit: 50 });
    return { ...found, activity };
  });

  app.get("/v1/activity", async (req) => {
    const q = activityQuery.parse(req.query);
    return listActivity(db, { slug: q.collection, kinds: q.kind, limit: q.limit, before: q.before });
  });

  app.get("/v1/drops", async () => ({ drops: await listDrops(db) }));

  app.get("/v1/search", async (req) => {
    const { q } = z.object({ q: z.string().trim().min(2).max(100) }).parse(req.query);
    return search(db, q);
  });

  app.get("/v1/accounts/:address/items", async (req) => {
    const who = address.parse((req.params as { address: string }).address);
    const { by } = z.object({ by: z.enum(["owner", "creator"]).default("owner") }).parse(req.query);
    return pageOfItems(db, itemQuery.parse(req.query), { [by]: who });
  });

  const who = (req: { params: unknown }) => address.parse((req.params as { address: string }).address);

  app.get("/v1/accounts/:address/portfolio", async (req) => portfolio(db, who(req), config.MARKET_FEE_BPS));

  app.get("/v1/accounts/:address/portfolio/history", async (req) => ({ history: await portfolioHistory(db, who(req), days.parse(req.query).days) }));

  app.get("/v1/accounts/:address/tax.csv", async (req, reply) => {
    const now = new Date().getUTCFullYear();
    const { year } = z.object({ year: z.coerce.number().int().min(2018).max(now).default(now) }).parse(req.query);
    const addr = who(req);
    return reply
      .type("text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="terrastra-${addr.slice(0, 8)}-${year}.csv"`)
      .send(await taxCsv(db, addr, config.MARKET_FEE_BPS, year));
  });

  app.get("/v1/accounts/:address/offers", async (req) => {
    const addr = address.parse((req.params as { address: string }).address);
    const { side } = z.object({ side: z.enum(["made", "received"]).default("made") }).parse(req.query);
    return { offers: await accountOffers(db, addr, side) };
  });

  app.get("/v1/accounts/:address/activity", async (req) => {
    const addr = address.parse((req.params as { address: string }).address);
    const q = activityQuery.parse(req.query);
    return listActivity(db, { address: addr, kinds: q.kind, limit: q.limit, before: q.before });
  });
}
