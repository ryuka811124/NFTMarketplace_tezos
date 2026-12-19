import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { eq } from "drizzle-orm";
import { ZodError } from "zod";
import type { Config } from "./config";
import type { Database } from "./db/client";
import { indexerState } from "./db/schema";
import { accountRoutes } from "./routes/account";
import { currentRate } from "./rates";
import type { Blobs } from "./media/blobs";
import { mediaLibrary } from "./media/library";
import type { Pinner } from "./media/pin";
import { catalogRoutes } from "./routes/catalog";
import { mediaRoutes } from "./routes/media";

export interface AppDeps {
  config: Config;
  database: Database;
  blobs: Blobs;
  pinner: Pinner;
}

export async function buildApp({ config, database, blobs, pinner }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.NODE_ENV === "test" ? false : { level: "info" },
    trustProxy: true,
  });

  await app.register(cookie);
  await app.register(cors, { origin: config.CORS_ORIGINS, credentials: true, methods: ["GET", "POST", "PUT", "DELETE"] });
  await app.register(rateLimit, { max: 300, timeWindow: "1 minute" });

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
  catalogRoutes(app, database.db);
  accountRoutes(app, database.db, config);
  mediaRoutes(app, mediaLibrary(database.db, blobs, pinner, config), pinner, config);
  return app;
}
