import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { validateContractAddress, ValidationResult } from "@taquito/utils";
import { z } from "zod";
import type { Config } from "../config";
import { rowsOf, type Db } from "../db/client";
import { adminLog, cases, collections, DOCUMENT_KINDS, documentReads, documents, indexerState, kycChecks, propertyUpdates, rentDistributions, tokens } from "../db/schema";
import { decide, investorStatus, lastCheck, personaDecision, personaSigned, providerOf, startCheck } from "../kyc";
import type { Blobs } from "../media/blobs";
import { clamScan } from "../media/scan";
import { notify } from "../notify/notify";
import { holdersAt, latestUpdates, propertyFigures, rentOf, splitRent } from "../property";
import type { Secrets } from "../secret";
import { requireAccount } from "./account";
import { address } from "./catalog";

const LINK_SECONDS = 120;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), "not a date");
const name = z.string().trim().min(2).max(120);
const percent = z.number().min(0).max(100);

/** The type of a file from its first bytes. Only types that cannot run anything. */
const sniff = (b: Buffer) =>
  b.subarray(0, 5).toString("latin1") === "%PDF-" ? { mime: "application/pdf", ext: "pdf" }
  : b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? { mime: "image/png", ext: "png" }
  : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? { mime: "image/jpeg", ext: "jpg" }
  : null;

export function propertyRoutes(app: FastifyInstance, db: Db, config: Config, secrets: Secrets, blobs: Blobs) {
  const isAdmin = (a: string | null) => !!a && config.ADMIN_ADDRESSES.includes(a);
  const slugOf = (req: FastifyRequest) => (req.params as { slug: string }).slug;
  const idOf = (req: FastifyRequest) => z.coerce.number().int().positive().parse((req.params as { id: string }).id);
  const addressOf = (req: FastifyRequest) => address.parse((req.params as { address: string }).address);

  app.get("/v1/collections/:slug/property", async (req, reply) => (await propertyFigures(db, slugOf(req))) ?? reply.code(404).send({ error: "not a property" }));
  app.get("/v1/accounts/:address/rent", async (req) => ({ rent: await rentOf(db, addressOf(req)) }));

  /* ---------------------------------------------------- Investor checks */

  app.get("/v1/accounts/:address/investor", async (req) => investorStatus(db, addressOf(req)));

  app.get("/v1/me/kyc", { preHandler: requireAccount }, async (req) => {
    const check = await lastCheck(db, req.account!);
    return {
      provider: providerOf(config),
      check: check ? { status: check.status, registered: !!check.opHash, at: check.createdAt } : null,
      investor: await investorStatus(db, req.account!),
    };
  });

  app.post("/v1/me/kyc", { preHandler: requireAccount, config: { rateLimit: { max: 10, timeWindow: "1 hour" } } }, async (req) => startCheck(db, config, req.account!));

  // In its own scope: the signature covers the exact bytes of the body.
  void app.register(async (scope) => {
    scope.removeContentTypeParser("application/json");
    scope.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
    scope.post("/v1/kyc/persona", async (req, reply) => {
      const body = req.body as Buffer;
      if (!config.PERSONA_WEBHOOK_SECRET || !personaSigned(config.PERSONA_WEBHOOK_SECRET, String(req.headers["persona-signature"] ?? ""), body)) return reply.code(401).send({ error: "bad signature" });
      const d = personaDecision(JSON.parse(body.toString("utf8")));
      if (d) {
        const [check] = await db.select().from(kycChecks).where(and(eq(kycChecks.reference, d.reference), eq(kycChecks.provider, "persona")));
        if (check) await decide(db, config, check.id, { approved: d.approved, at: d.at });
      }
      return { ok: true };
    });
  });

  /* -------------------------------------------------------- Applications */

  /** An issuer asks to bring a property here. Our team answers; nothing is created by itself. */
  app.post("/v1/me/applications", { preHandler: requireAccount, config: { rateLimit: { max: 5, timeWindow: "1 hour" } } }, async (req, reply) => {
    const b = z
      .object({
        name,
        description: z.string().trim().max(2_000).default(""),
        address: name,
        spv: name,
        valuationUsd: z.number().int().min(10_000).max(1e11),
        units: z.number().int().min(1).max(1e12),
        yieldPct: z.number().min(0).max(100),
      })
      .parse(req.body);
    const { description, ...data } = b;
    const [row] = await db
      .insert(cases)
      .values({ kind: "issuer", openedBy: req.account!, target: {}, targetKey: `property:${b.name.toLowerCase()}`, reason: "property", details: description, data })
      .onConflictDoNothing()
      .returning({ id: cases.id });
    if (!row) return reply.code(409).send({ error: "You applied with this property already. Our team will answer." });
    await notify(db, config.ADMIN_ADDRESSES.map((a) => ({ address: a, topic: "account" as const, key: `case:${row.id}`, href: "/admin", title: `A new property: ${b.name}`, body: b.address })));
    return reply.code(201).send({ id: row.id });
  });

  /* ------------------------------------------------ What issuers report */

  /** For the issuer of a property, or an admin. */
  const issuerOnly = {
    preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
      if (!req.account) return reply.code(401).send({ error: "sign in first" });
      const [c] = await db.select().from(collections).where(eq(collections.slug, slugOf(req)));
      if (!c?.display.estate || (c.creatorAddr !== req.account && !isAdmin(req.account))) return reply.code(403).send({ error: "Only the issuer of this property can do that." });
    },
  };

  app.get("/v1/collections/:slug/updates", issuerOnly, async (req) => ({ updates: await latestUpdates(db, slugOf(req)) }));

  app.post("/v1/collections/:slug/updates", issuerOnly, async (req, reply) => {
    const b = z
      .object({
        day,
        valuationUsd: z.number().positive().max(1e11).optional(),
        occupancyPct: percent.optional(),
        nextPayout: day.optional(),
        areaRentUsd: z.number().positive().max(1e5).optional(),
        areaVacancyPct: percent.optional(),
        source: name,
      })
      .refine((u) => Object.keys(u).length > 2, "give at least one figure")
      .parse(req.body);
    const [row] = await db.insert(propertyUpdates).values({ ...b, slug: slugOf(req), by: req.account! }).returning({ id: propertyUpdates.id });
    return reply.code(201).send(row);
  });

  app.delete("/v1/collections/:slug/updates/:id", issuerOnly, async (req) => {
    await db.delete(propertyUpdates).where(and(eq(propertyUpdates.id, idOf(req)), eq(propertyUpdates.slug, slugOf(req))));
    return { ok: true };
  });

  /* ---------------------------------------------------------- Data room */

  const mayOpen = async (d: typeof documents.$inferSelect, who: string | null) => {
    if (d.access === "public") return true;
    if (!who) return false;
    if (isAdmin(who)) return true;
    const [c] = await db.select().from(collections).where(eq(collections.slug, d.slug));
    if (c.creatorAddr === who) return true;
    if (d.access === "verified") return (await investorStatus(db, who)).verified;
    const held = rowsOf<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM holdings WHERE contract = ${c.contract} AND owner = ${who} AND amount > 0`));
    return held[0].n > 0;
  };
  const findDocument = async (id: number) => (await db.select().from(documents).where(and(eq(documents.id, id), isNull(documents.removedAt))))[0];

  app.get("/v1/collections/:slug/documents", async (req) => {
    const rows = await db.select().from(documents).where(and(eq(documents.slug, slugOf(req)), isNull(documents.removedAt))).orderBy(desc(documents.id));
    return {
      documents: await Promise.all(rows.map(async (d) => ({ id: d.id, title: d.title, kind: d.kind, access: d.access, mime: d.mime, bytes: d.bytes, sha256: d.sha256, at: d.createdAt, open: await mayOpen(d, req.account) }))),
    };
  });

  const limit = config.MEDIA_MAX_MB * 1024 * 1024;
  app.post("/v1/collections/:slug/documents", { ...issuerOnly, bodyLimit: limit }, async (req, reply) => {
    const q = z.object({ title: name, kind: z.enum(DOCUMENT_KINDS), access: z.enum(["public", "verified", "holders"]) }).parse(req.query);
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: "send the file as application/octet-stream" });
    const file = req.body;
    const type = sniff(file);
    if (!type) return reply.code(415).send({ error: "Use a PDF, PNG or JPEG file." });
    if (config.CLAMAV_ADDRESS && (await clamScan(config.CLAMAV_ADDRESS, file))) return reply.code(422).send({ error: "The virus scanner refused this file." });
    const blob = `documents/${randomBytes(16).toString("hex")}`;
    await blobs.put(blob, secrets.seal("documents", file));
    const sha256 = createHash("sha256").update(file).digest("hex");
    const [row] = await db.insert(documents).values({ ...q, slug: slugOf(req), mime: type.mime, bytes: file.length, sha256, blob, by: req.account! }).returning({ id: documents.id });
    return reply.code(201).send({ id: row.id, sha256 });
  });

  app.delete("/v1/collections/:slug/documents/:id", issuerOnly, async (req, reply) => {
    const [gone] = await db.update(documents).set({ removedAt: new Date() }).where(and(eq(documents.id, idOf(req)), eq(documents.slug, slugOf(req)), isNull(documents.removedAt))).returning();
    if (!gone) return reply.code(404).send({ error: "not found" });
    // The row stays, so that the list of readers does too.
    await blobs.delete(gone.blob);
    return { ok: true };
  });

  app.get("/v1/collections/:slug/documents/:id/reads", issuerOnly, async (req) => ({
    reads: await db
      .select({ address: documentReads.address, at: documentReads.createdAt })
      .from(documentReads)
      .innerJoin(documents, eq(documents.id, documentReads.documentId))
      .where(and(eq(documentReads.documentId, idOf(req)), eq(documents.slug, slugOf(req))))
      .orderBy(desc(documentReads.id))
      .limit(200),
  }));

  /** A link that opens one document for two minutes, for the person who asked. */
  app.post("/v1/documents/:id/link", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const d = await findDocument(idOf(req));
    if (!d) return reply.code(404).send({ error: "not found" });
    if (!(await mayOpen(d, req.account))) return reply.code(403).send({ error: d.access === "holders" ? "Only holders of this property can open it." : "Only verified investors can open it." });
    const until = Math.floor(Date.now() / 1000) + LINK_SECONDS;
    const who = req.account ?? "";
    return { path: `/v1/documents/${d.id}/file?who=${who}&until=${until}&sig=${secrets.sign("document-links", `${d.id}.${who}.${until}`)}` };
  });

  app.get("/v1/documents/:id/file", async (req, reply) => {
    const q = z.object({ who: z.string().max(40), until: z.coerce.number().int(), sig: z.string().max(100) }).parse(req.query);
    const id = idOf(req);
    if (q.until < Date.now() / 1000 || !secrets.verify("document-links", `${id}.${q.who}.${q.until}`, q.sig)) return reply.code(403).send({ error: "This link has expired. Open the document again from its page." });
    const d = await findDocument(id);
    const sealed = d && (await blobs.get(d.blob));
    if (!d || !sealed) return reply.code(404).send({ error: "not found" });
    const file = secrets.open("documents", sealed);
    await db.insert(documentReads).values({ documentId: id, address: q.who || null });
    const ext = d.mime === "application/pdf" ? "pdf" : d.mime === "image/png" ? "png" : "jpg";
    return reply
      .headers({
        "content-type": d.mime,
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${d.title}.${ext}`)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "referrer-policy": "no-referrer",
      })
      .send(file);
  });

  /* -------------------------------------------------------------- Admins */

  const adminOnly = {
    preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
      if (!isAdmin(req.account)) return reply.code(404).send({ error: "not found" });
    },
  };
  const log = (req: FastifyRequest, action: string, target: string, note = "") => db.insert(adminLog).values({ admin: req.account!, action, target, note });

  app.get("/v1/admin/investors", adminOnly, async () => ({
    provider: providerOf(config),
    /** Whether this server writes approvals to the chain by itself. */
    automatic: !!config.KYC_OPERATOR_KEY,
    checks: await Promise.all((await db.select().from(kycChecks).orderBy(sql`status = 'pending' DESC`, desc(kycChecks.id)).limit(200)).map(async (c) => ({ ...c, investor: await investorStatus(db, c.address) }))),
  }));

  app.post("/v1/admin/investors/:id", adminOnly, async (req, reply) => {
    const b = z.object({ approved: z.boolean(), tier: z.number().int().min(1).max(10).default(1), note: z.string().trim().min(3, "say what you checked").max(500) }).parse(req.body);
    const saved = await decide(db, config, idOf(req), b);
    if (!saved) return reply.code(404).send({ error: "not found" });
    await log(req, b.approved ? "approve_investor" : "reject_investor", saved.address, b.note);
    if (b.approved && saved.status !== "approved") return reply.code(422).send({ error: "This address is blocked, so it was turned down." });
    return { ok: true };
  });

  /** Show a contract's tokens on the site. The indexer reads its history from the first block. */
  app.post("/v1/admin/collections", adminOnly, async (req, reply) => {
    const usd = z.number().positive().max(1e12);
    const b = z
      .object({
        contract: z.string().refine((v) => validateContractAddress(v) === ValidationResult.VALID, "not a contract address"),
        slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "use a-z, 0-9 and -").max(60),
        name,
        category: z.enum(["estate", "games", "art"]),
        creator: name,
        creatorAddr: address,
        description: z.string().trim().max(5_000).default(""),
        royaltyPct: z.number().min(0).max(25).default(0),
        cover: z.string().max(300).default(""),
        estate: z
          .object({ location: name, at: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(), type: name, valuationUsd: usd, targetYield: percent, minInvestUsd: z.number().min(0), unitPriceUsd: usd, totalUnits: z.number().int().positive(), fundedPct: percent.default(0), spv: name, distributions: name, occupancy: percent })
          .optional(),
        game: z.object({ game: name, utility: z.string().trim().max(500) }).optional(),
      })
      .refine((c) => (c.category === "estate") === !!c.estate, "a property needs its figures, and only a property has them")
      .parse(req.body);
    const { estate, game, cover, ...row } = b;
    const look = { estate: { style: "house" as const, itemNoun: "Unit" }, games: { style: "dice" as const, itemNoun: "Item" }, art: { style: "strata" as const, itemNoun: "Artwork" } }[b.category];
    const [added] = await db
      .insert(collections)
      .values({ ...row, supply: 0, indexed: true, display: { style: look.style, palette: ["#0E1B2C", "#FF6B3D", "#F4C98B", "#3FD9A0", "#9C8CFF", "#F3F0EA"], cover, itemNoun: look.itemNoun, traitSpec: {}, estate, game } })
      .onConflictDoNothing()
      .returning({ slug: collections.slug });
    if (!added) return reply.code(409).send({ error: "This contract or this short name is on the site already." });
    await log(req, "add_collection", added.slug, b.contract);
    return reply.code(201).send(added);
  });

  /** Payouts, newest first, and for an open one who gets what. */
  app.get("/v1/admin/rent", adminOnly, async () => ({
    /** The newest block we know, for a snapshot of today. */
    level: (await db.select().from(indexerState).where(eq(indexerState.name, "main")))[0]?.level ?? null,
    distributions: (
      await db
        .select({ d: rentDistributions, slug: collections.slug, name: collections.name, allocated: sql<string>`(SELECT coalesce(sum(s.amount_mutez), 0) FROM rent_shares s WHERE s.rent_contract = ${rentDistributions.rentContract} AND s.distribution_id = ${rentDistributions.id})` })
        .from(rentDistributions)
        .innerJoin(collections, eq(collections.contract, rentDistributions.contract))
        .where(sql`${rentDistributions.rentContract} NOT LIKE 'demo:%'`)
        .orderBy(desc(rentDistributions.openedAt))
        .limit(50)
    ).map((r) => ({ id: r.d.id, rentContract: r.d.rentContract, slug: r.slug, name: r.name, tokenId: r.d.tokenId, period: r.d.period, level: r.d.snapshotLevel, total: r.d.totalMutez / 1e6, allocated: Number(r.allocated) / 1e6, status: r.d.status, at: r.d.openedAt })),
  }));

  app.get("/v1/admin/rent/plan", adminOnly, async (req, reply) => {
    const q = z.object({ slug: z.string(), tokenId: z.coerce.number().int().nonnegative(), level: z.coerce.number().int().positive(), totalMutez: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).parse(req.query);
    const [c] = await db.select().from(collections).where(and(eq(collections.slug, q.slug), eq(collections.indexed, true)));
    if (!c) return reply.code(404).send({ error: "Rent can be paid only for a property that is on the chain." });
    const holders = await holdersAt(config.tzktUrl, c.contract, q.tokenId, q.level);
    const shares = splitRent(holders, q.totalMutez);
    const [t] = await db.select({ max: tokens.maxSupply }).from(tokens).where(and(eq(tokens.contract, c.contract), eq(tokens.tokenId, q.tokenId)));
    return { contract: c.contract, shares, units: holders.reduce((a, h) => a + h.units, 0), maxSupply: t?.max ?? null };
  });
}
