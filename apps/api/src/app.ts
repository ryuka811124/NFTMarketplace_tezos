import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import { eq } from "drizzle-orm";
import { z, ZodError } from "zod";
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
import type { Guard } from "./permits";
import { permitRoutes } from "./routes/permits";
import type { SendMail } from "./notify/channels";
import { sameText, type Secrets } from "./secret";
import { databaseReady, mayReadMetrics, openMetrics, type Metrics } from "./observe/metrics";
import { report, withoutQuery } from "./observe/sentry";

export interface AppDeps {
  config: Config;
  database: Database;
  blobs: Blobs;
  pinner: Pinner;
  secrets: Secrets;
  /** Sends email. Null when it is not set up. */
  mail: SendMail | null;
  metrics?: Metrics;
  /** Signs permits for guarded drops. Null when no key is set. */
  guard?: Guard | null;
}

export async function buildApp({ config, database, blobs, pinner, secrets, mail, metrics = openMetrics(database.db), guard = null }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.NODE_ENV === "test" ? false : {
      level: "info",
      // Links to private files carry their signature in the query string: keep it out of the log.
      serializers: { req: (r: { method: string; url: string; ip: string }) => ({ method: r.method, url: withoutQuery(r.url), ip: r.ip }) },
    },
    trustProxy: (_address: string, hop: number) => hop < config.TRUST_PROXY,
  });

  metrics.watch(app);
  // Answers are data, never pages: nothing in them may run or be framed.
  app.addHook("onSend", async (_req, reply) => {
    const set = (name: string, value: string) => void (reply.hasHeader(name) || reply.header(name, value));
    set("x-content-type-options", "nosniff");
    set("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    set("referrer-policy", "no-referrer");
    if (config.COOKIE_SECURE) set("strict-transport-security", "max-age=63072000; includeSubDomains");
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
    if (status >= 500) {
      req.log.error(err);
      report(err, { route: req.routeOptions.url ?? "none" });
    }
    const message = err instanceof Error ? err.message : "request failed";
    return reply.code(status).send({ error: status >= 500 ? "internal error" : message });
  });

  /** The process runs. Restart it when this fails. */
  app.get("/health", async () => ({ ok: true, db: database.engine }));
  /** It can serve: send no visitors here while this fails. */
  app.get("/ready", { config: { rateLimit: false } }, async (_req, reply) => {
    const ok = await databaseReady(database.db);
    return reply.code(ok ? 200 : 503).send({ ok });
  });
  app.get("/metrics", { config: { rateLimit: false } }, async (req, reply) => {
    if (!mayReadMetrics(config.METRICS_TOKEN, req.headers.authorization)) return reply.code(404).send({ error: "not found" });
    return reply.header("content-type", metrics.registry.contentType).send(await metrics.registry.metrics());
  });
  // Browsers report here what the site's Content Security Policy blocked.
  app.addContentTypeParser("application/csp-report", { parseAs: "string", bodyLimit: 16_384 }, app.getDefaultJsonParser("remove", "remove"));
  app.post("/v1/csp-reports", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const r = z.object({ "csp-report": z.object({ "effective-directive": z.string().max(100).optional(), "violated-directive": z.string().max(200).optional(), "blocked-uri": z.string().max(2_000).default("") }) }).parse(req.body)["csp-report"];
    // What a visitor's browser extension adds to the page is not our concern.
    if (!/^[a-z-]+-extension/.test(r["blocked-uri"])) {
      const directive = r["effective-directive"] ?? r["violated-directive"] ?? "";
      metrics.countCsp(directive);
      req.log.warn({ directive: directive.slice(0, 40), blocked: r["blocked-uri"].split(/[?#]/)[0].slice(0, 200) }, "blocked by the site's security policy");
    }
    return reply.code(204).send();
  });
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
    /** The key to name as the guard of a drop, so that this API gives its permits. */
    dropGuard: guard?.publicKey ?? null,
    xtzUsd: await currentRate(database.db),
  }));
  /** The last indexed block: an operation included at or before it is in the data. */
  app.get("/v1/indexer", async () => {
    const [state] = await database.db.select().from(indexerState).where(eq(indexerState.name, "main"));
    return { level: state?.level ?? null, updatedAt: state?.updatedAt ?? null };
  });
  catalogRoutes(app, database.db, config);
  accountRoutes(app, database.db, config);
  permitRoutes(app, database.db, guard, secrets);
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
