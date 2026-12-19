import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { ZodError } from "zod";
import type { Config } from "./config";
import type { Database } from "./db/client";
import { accountRoutes } from "./routes/account";
import { currentRate } from "./rates";
import { catalogRoutes } from "./routes/catalog";

export interface AppDeps {
  config: Config;
  database: Database;
}

export async function buildApp({ config, database }: AppDeps): Promise<FastifyInstance> {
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
    contracts: { marketplace: config.INDEXER_MARKETPLACE ?? null },
    xtzUsd: await currentRate(database.db),
  }));
  catalogRoutes(app, database.db);
  accountRoutes(app, database.db, config);
  return app;
}
