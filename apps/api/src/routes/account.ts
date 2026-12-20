import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { validateAddress, ValidationResult } from "@taquito/utils";
import { z } from "zod";
import {
  hashToken,
  newNonce,
  newSessionToken,
  NONCE_TTL_MS,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  signInMessage,
  verifySignIn,
} from "../auth";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { authNonces, collections, likes, profiles, sessions, tokens, watchlist } from "../db/schema";
import { isBlocked } from "../moderation";
import { address } from "./catalog";

/** Sign-in also checks the address checksum; read routes accept demo addresses. */
const realAddress = address.refine((v) => validateAddress(v) === ValidationResult.VALID, "invalid address checksum");

declare module "fastify" {
  interface FastifyRequest {
    account: string | null;
  }
}

const httpsOrIpfs = z
  .string()
  .max(300)
  .refine((v) => /^https:\/\//.test(v) || /^ipfs:\/\//.test(v), "must be an https:// or ipfs:// URL");

const ProfileInput = z.object({
  displayName: z.string().trim().min(1).max(40).nullable().optional(),
  bio: z.string().trim().max(280).nullable().optional(),
  avatarUrl: httpsOrIpfs.nullable().optional(),
  exhibitions: z
    .array(z.object({ title: z.string().trim().min(1).max(120), place: z.string().trim().min(1).max(120), year: z.number().int().min(1900).max(2100), url: z.url({ protocol: /^https$/ }).max(300).optional() }))
    .max(30)
    .optional(),
  links: z
    .object({ website: httpsOrIpfs.optional(), x: z.string().max(40).optional(), instagram: z.string().max(40).optional() })
    .optional(),
});

const publicProfile = (address: string, p?: typeof profiles.$inferSelect) => ({
  address,
  displayName: p?.displayName ?? null,
  bio: p?.bio ?? null,
  avatarUrl: p?.avatarUrl ?? null,
  links: p?.links ?? {},
  exhibitions: p?.exhibitions ?? [],
  verified: p?.verifiedAt != null,
});

/** For routes that need a signed-in wallet. */
export const requireAccount = async (req: FastifyRequest, reply: FastifyReply) => {
  if (!req.account) return reply.code(401).send({ error: "sign in first" });
};

export function accountRoutes(app: FastifyInstance, db: Db, config: Config) {
  const cookieOptions = {
    path: "/",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: config.COOKIE_SECURE,
  };

  app.decorateRequest("account", null);
  app.addHook("onRequest", async (req) => {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const [s] = await db
      .select({ address: sessions.address })
      .from(sessions)
      .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())));
    req.account = s?.address ?? null;
  });

  const authLimit = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

  /* ------------------------------------------------------------- Sign-in */

  app.post("/v1/auth/nonce", authLimit, async (req) => {
    const body = z.object({ address: realAddress }).parse(req.body);
    const nonce = newNonce();
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + NONCE_TTL_MS);
    const message = signInMessage({ domain: config.AUTH_DOMAIN, address: body.address, nonce, issuedAt, expiresAt, network: config.TEZOS_NETWORK });
    await db.insert(authNonces).values({ nonce, address: body.address, message, expiresAt });
    return { nonce, message, expiresAt: expiresAt.toISOString() };
  });

  app.post("/v1/auth/verify", authLimit, async (req, reply) => {
    const body = z
      .object({ address, nonce: z.string().regex(/^[0-9a-f]{32}$/), publicKey: z.string().max(200), signature: z.string().max(300) })
      .parse(req.body);

    // Spend the nonce first, atomically, so a signature can never be replayed.
    const [challenge] = await db
      .update(authNonces)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(authNonces.nonce, body.nonce),
          eq(authNonces.address, body.address),
          isNull(authNonces.usedAt),
          gt(authNonces.expiresAt, new Date()),
        ),
      )
      .returning({ message: authNonces.message });
    if (!challenge) return reply.code(401).send({ error: "challenge expired or already used" });

    const result = verifySignIn({ address: body.address, publicKey: body.publicKey, signature: body.signature, message: challenge.message });
    if (!result.ok) return reply.code(401).send({ error: result.reason });

    if (await isBlocked(db, body.address)) return reply.code(403).send({ error: "This address may not use Terrastra." });

    const token = newSessionToken();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await db.insert(sessions).values({
      tokenHash: hashToken(token),
      address: body.address,
      userAgent: req.headers["user-agent"]?.slice(0, 300) ?? null,
      expiresAt,
    });
    reply.setCookie(SESSION_COOKIE, token, { ...cookieOptions, expires: expiresAt });
    return { address: body.address, expiresAt: expiresAt.toISOString() };
  });

  app.post("/v1/auth/logout", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
    reply.clearCookie(SESSION_COOKIE, cookieOptions);
    return { ok: true };
  });

  /* ------------------------------------------------------------- Account */

  app.get("/v1/me", { preHandler: requireAccount }, async (req) => {
    const me = req.account!;
    const [[profile], watched, liked] = await Promise.all([
      db.select().from(profiles).where(eq(profiles.address, me)),
      db.select({ slug: watchlist.slug }).from(watchlist).where(eq(watchlist.address, me)).orderBy(watchlist.createdAt),
      db
        .select({ slug: collections.slug, tokenId: likes.tokenId })
        .from(likes)
        .innerJoin(collections, eq(collections.contract, likes.contract))
        .where(eq(likes.address, me))
        .orderBy(likes.createdAt),
    ]);
    return {
      profile: publicProfile(me, profile),
      watchlist: watched.map((w) => w.slug),
      likes: liked.map((l) => `${l.slug}:${l.tokenId}`),
      admin: config.ADMIN_ADDRESSES.includes(me),
    };
  });

  app.put("/v1/me/profile", { preHandler: requireAccount }, async (req) => {
    const input = ProfileInput.parse(req.body);
    const values = {
      address: req.account!,
      displayName: input.displayName ?? null,
      bio: input.bio ?? null,
      avatarUrl: input.avatarUrl ?? null,
      links: input.links ?? {},
      exhibitions: input.exhibitions,
      updatedAt: new Date(),
    };
    const [saved] = await db
      .insert(profiles)
      .values(values)
      .onConflictDoUpdate({ target: profiles.address, set: { ...values, address: undefined } })
      .returning();
    return { profile: publicProfile(saved.address, saved) };
  });

  app.get("/v1/profiles/:address", async (req) => {
    const addr = address.parse((req.params as { address: string }).address);
    const [profile] = await db.select().from(profiles).where(eq(profiles.address, addr));
    return { profile: publicProfile(addr, profile) };
  });

  /* ------------------------------------------------- Watchlist and likes */

  app.put("/v1/me/watchlist/:slug", { preHandler: requireAccount }, async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const [c] = await db.select({ slug: collections.slug }).from(collections).where(eq(collections.slug, slug));
    if (!c) return reply.code(404).send({ error: "collection not found" });
    await db.insert(watchlist).values({ address: req.account!, slug }).onConflictDoNothing();
    return { ok: true };
  });

  app.delete("/v1/me/watchlist/:slug", { preHandler: requireAccount }, async (req) => {
    const { slug } = req.params as { slug: string };
    await db.delete(watchlist).where(and(eq(watchlist.address, req.account!), eq(watchlist.slug, slug)));
    return { ok: true };
  });

  const tokenParams = z.object({ slug: z.string(), id: z.coerce.number().int().nonnegative() });
  const findToken = async (slug: string, id: number) => {
    const [t] = await db
      .select({ contract: tokens.contract, tokenId: tokens.tokenId })
      .from(tokens)
      .innerJoin(collections, eq(collections.contract, tokens.contract))
      .where(and(eq(collections.slug, slug), eq(tokens.tokenId, id)));
    return t;
  };

  app.put("/v1/me/likes/:slug/:id", { preHandler: requireAccount }, async (req, reply) => {
    const p = tokenParams.parse(req.params);
    const t = await findToken(p.slug, p.id);
    if (!t) return reply.code(404).send({ error: "item not found" });
    const likesNow = await db.transaction(async (tx) => {
      const added = await tx.insert(likes).values({ address: req.account!, ...t }).onConflictDoNothing().returning();
      const [row] = await tx
        .update(tokens)
        .set({ likes: sql`${tokens.likes} + ${added.length}` })
        .where(and(eq(tokens.contract, t.contract), eq(tokens.tokenId, t.tokenId)))
        .returning({ likes: tokens.likes });
      return row.likes;
    });
    return { likes: likesNow };
  });

  app.delete("/v1/me/likes/:slug/:id", { preHandler: requireAccount }, async (req, reply) => {
    const p = tokenParams.parse(req.params);
    const t = await findToken(p.slug, p.id);
    if (!t) return reply.code(404).send({ error: "item not found" });
    const likesNow = await db.transaction(async (tx) => {
      const removed = await tx
        .delete(likes)
        .where(and(eq(likes.address, req.account!), eq(likes.contract, t.contract), eq(likes.tokenId, t.tokenId)))
        .returning();
      const [row] = await tx
        .update(tokens)
        .set({ likes: sql`greatest(${tokens.likes} - ${removed.length}, 0)` })
        .where(and(eq(tokens.contract, t.contract), eq(tokens.tokenId, t.tokenId)))
        .returning({ likes: tokens.likes });
      return row.likes;
    });
    return { likes: likesNow };
  });
}
