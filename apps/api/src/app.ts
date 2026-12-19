import { createHash, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import { eq } from "drizzle-orm";
import { ZodError } from "zod";
import type { Config } from "./config";
import type { Database } from "./db/client";
import { indexerState } from "./db/schema";
import { journalRoutes } from "./routes/journal";
import { worldRoutes } from "./routes/worlds";
import { accountRoutes } from "./routes/account";
import { currentRate } from "./rates";
import type { Blobs } from "./media/blobs";
import { mediaLibrary } from "./media/library";
import type { Pinner } from "./media/pin";
import { catalogRoutes } from "./routes/catalog";
import { mediaRoutes } from "./routes/media";
import { moderationRoutes } from "./routes/moderation";
import { notificationRoutes } from "./routes/notifications";
import { propertyRoutes } from "./routes/property";
import { partnerKeys, partnerRoutes } from "./routes/partners";
import { streamRoutes } from "./routes/stream";
import type { SendMail } from "./notify/channels";
import type { Secrets } from "./secret";

const sameText = (a: string, b: string) => {
  const [x, y] = [a, b].map((s) => createHash("sha256").update(s).digest());
  return timingSafeEqual(x, y);
};

export interface AppDeps {
  config: Config;
  database: Database;
  blobs: Blobs;
  pinner: Pinner;
  secrets: Secrets;
  /** Sends email. Null when it is not set up. */
  mail: SendMail | null;
}

export async function buildApp({ config, database, blobs, pinner, secrets, mail }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.NODE_ENV === "test" ? false : { level: "info" },
    trustProxy: (_address: string, hop: number) => hop < config.TRUST_PROXY,
  });

  await app.register(cookie);
  await app.register(cors, { origin: config.CORS_ORIGINS, credentials: true, methods: ["GET", "POST", "PUT", "DELETE"] });
  partnerKeys(app, database.db);
  await app.register(rateLimit, {
    timeWindow: "1 minute",
    max: (req) => (req.partner && req.partner !== "bad" ? 1_200 : config.RATE_LIMIT),
    allowList: (req) => !!config.WEB_SERVER_KEY && sameText(String(req.headers["x-web-server-key"] ?? ""), config.WEB_SERVER_KEY),
    keyGenerator: (req) => (req.partner && req.partner !== "bad" ? `key ${req.partner.id}` : req.ip),
  });
  await app.register(websocket, { options: { maxPayload: 1024 } });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: "invalid request", issues: err.issues.map((i) => ({ path: i.path, message: i.message })) });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    const message = err instanceof Error ? err.message : "request failed";
    return reply.code(status).send({ error: status >= 500 ? "internal error" : message });
  });

  app.get("/health", async () => ({ ok: true, db: database.engine }));
  /** What the front end needs to know about this deployment. */
  app.get("/v1/config", async () => ({
    network: config.TEZOS_NETWORK,
    feeBps: config.MARKET_FEE_BPS,
    contracts: {
      marketplace: config.INDEXER_MARKETPLACE ?? null,
      studio: config.STUDIO_CONTRACT ?? null,
      gameStudio: config.GAME_STUDIO_CONTRACT ?? null,
      drops: config.DROPS_CONTRACT ?? null,
      registry: config.REGISTRY_CONTRACT ?? null,
      rent: config.RENT_CONTRACT ?? null,
    },
    /** Uploads: the largest file taken, and whether tokens can be minted (IPFS is set up). */
    media: { maxMb: config.MEDIA_MAX_MB, minting: pinner.ready },
    xtzUsd: await currentRate(database.db),
  }));
  /** The last indexed block: an operation included at or before it is in the data. */
  app.get("/v1/indexer", async () => {
    const [state] = await database.db.select().from(indexerState).where(eq(indexerState.name, "main"));
    return { level: state?.level ?? null, updatedAt: state?.updatedAt ?? null };
  });
  catalogRoutes(app, database.db, config);
  accountRoutes(app, database.db, config);
  moderationRoutes(app, database.db, config);
  propertyRoutes(app, database.db, config, secrets, blobs);
  worldRoutes(app, database.db, config);
  journalRoutes(app, database.db, config);
  notificationRoutes(app, database.db, config, secrets, mail);
  partnerRoutes(app, database.db, config, secrets);
  streamRoutes(app, database.db, config);
  mediaRoutes(app, mediaLibrary(database.db, blobs, pinner, config), pinner, config);
  return app;
}
