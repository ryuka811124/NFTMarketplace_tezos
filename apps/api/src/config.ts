import { z } from "zod";

/** Unset and empty mean the same. */
const optional = z.string().optional().transform((v) => v || undefined);

const Env = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default("127.0.0.1"),
  DATABASE_URL: optional,
  PGLITE_DIR: z.string().default(".data/pglite"),
  CORS_ORIGINS: z
    .string()
    .default("http://localhost:3000")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),
  TEZOS_NETWORK: z.enum(["mainnet", "shadownet"]).default("shadownet"),
  TZKT_URL: z.string().url().optional(),
  SEED_DEMO: z
    .string()
    .default("true")
    .transform((v) => v === "true"),
  NODE_ENV: z.string().default("development"),
  /** Host shown in the sign-in message; must be the site users sign in on. */
  AUTH_DOMAIN: z.string().default("localhost:3000"),
  /** Send the session cookie over HTTPS only. Defaults to on in production. */
  COOKIE_SECURE: z.enum(["true", "false"]).optional(),
  /** The Terrastra marketplace contract the indexer follows. */
  INDEXER_MARKETPLACE: optional,
  /** Shared collections where anyone creates tokens: one for art, one for game items. */
  STUDIO_CONTRACT: optional,
  GAME_STUDIO_CONTRACT: optional,
  DROPS_CONTRACT: optional,
  REGISTRY_CONTRACT: optional,
  RENT_CONTRACT: optional,
  /**
   * Run the indexer and the background jobs inside the API process. On by
   * default with the embedded database, which only one process can open.
   */
  EMBED_WORKERS: z.enum(["true", "false"]).optional(),
  /** Marketplace fee in basis points. Must match the contract's fee_bps. */
  MARKET_FEE_BPS: z.coerce.number().int().min(0).max(1000).default(150),
  /** Record XTZ/USD from Coinbase every minute. */
  RATES_ENABLED: z.string().default("true").transform((v) => v === "true"),
  /** Signs links and encrypts private files. Required in production. */
  APP_SECRET: optional,
  /** Proxies in front of the API whose X-Forwarded-For can be believed. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  /** The site, as people open it: used in messages. */
  SITE_URL: z.string().default("http://localhost:3000").transform((v) => v.replace(/\/$/, "")),
  /** This API, as the outside reaches it. */
  API_PUBLIC_URL: z.string().default("http://localhost:4000").transform((v) => v.replace(/\/$/, "")),
  /** smtps://user:password@host, and the sender's address. */
  SMTP_URL: optional,
  MAIL_FROM: z.string().default("Terrastra <notifications@localhost>"),
  TELEGRAM_BOT_TOKEN: optional,
  TELEGRAM_BOT_NAME: optional,
  /** Browser notifications. Make a pair with: npm run push:keys -w @terrastra/api */
  VAPID_PUBLIC_KEY: optional,
  VAPID_PRIVATE_KEY: optional,
  /** Let webhooks reach private addresses. For tests only. */
  WEBHOOKS_ALLOW_PRIVATE: z.string().default("false").transform((v) => v === "true"),
  /** Requests a minute from one address, without a partner key. */
  RATE_LIMIT: z.coerce.number().int().positive().default(300),
  /** Shared with the web server, whose pages are read for every visitor: it is not limited. */
  WEB_SERVER_KEY: z.string().min(16).optional().or(z.literal("").transform(() => undefined)),
  /** Opens /metrics to a Prometheus server that sends it as a bearer token. Without it, /metrics is closed. */
  METRICS_TOKEN: z.string().min(16).optional().or(z.literal("").transform(() => undefined)),
  /** Where the separate worker (npm run indexer) answers /ready and /metrics. Without it, it opens no port. */
  WORKER_PORT: z.string().optional().transform((v) => (v ? Number(v) : undefined)).pipe(z.number().int().positive().optional()),
  /** Wallets that may open /admin: verify, hide, ban. */
  ADMIN_ADDRESSES: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean))
    .refine((list) => list.every((a) => /^tz[1-4][1-9A-HJ-NP-Za-km-z]{33}$/.test(a)), "must be tz addresses, separated by commas"),
  /** Identity checks with Persona (withpersona.com). Without it, our team decides by hand. */
  PERSONA_API_KEY: optional,
  PERSONA_TEMPLATE_ID: optional,
  PERSONA_WEBHOOK_SECRET: optional,
  /** An operator of the registry contract: writes approved investors to the chain. */
  KYC_OPERATOR_KEY: optional,
  /** Signs permits to mint from guarded drops (src/permits.ts). Its public key is the "guard" of the drop. */
  DROP_GUARD_KEY: optional,
  /** Days until an investor has to be checked again. */
  KYC_VALID_DAYS: z.coerce.number().int().min(1).max(1_825).default(365),
  /** The Tezos nodes this server talks to, in order. */
  TEZOS_RPC_URLS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean)),
  /** Lists whose Tezos addresses are blocked, read once a day. Empty switches it off. */
  SANCTIONS_URLS: z
    .string()
    .default("https://www.treasury.gov/ofac/downloads/sdn.csv,https://www.treasury.gov/ofac/downloads/sdn_comments.csv")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),
  API_KEY_DAILY_QUOTA: z.coerce.number().int().positive().default(50_000),
  /** Where uploads and resized images are kept, unless an S3 bucket is set. */
  MEDIA_DIR: z.string().default(".data/media"),
  MEDIA_MAX_MB: z.coerce.number().positive().max(500).default(50),
  S3_ENDPOINT: optional,
  S3_BUCKET: optional,
  S3_REGION: z.string().default("auto"),
  S3_ACCESS_KEY_ID: optional,
  S3_SECRET_ACCESS_KEY: optional,
  /** IPFS pinning: Pinata, our own Kubo node, and a pinning service such as Filebase. */
  PINATA_JWT: optional,
  IPFS_API_URL: optional.transform((v) => v?.replace(/\/$/, "")),
  PINNING_SERVICE_URL: z.string().default("https://api.filebase.io/v1/ipfs").transform((v) => v.replace(/\/$/, "")),
  PINNING_SERVICE_TOKEN: optional,
  /** Gateways that files not stored here are read from, in order. */
  IPFS_GATEWAYS: z
    .string()
    .default("https://ipfs.io/ipfs,https://dweb.link/ipfs,https://gateway.pinata.cloud/ipfs")
    .transform((v) => v.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean)),
  /** host:port of a ClamAV daemon that scans uploads. */
  CLAMAV_ADDRESS: optional,
  INDEXER_START_LEVEL: z.coerce.number().int().positive().optional(),
  INDEXER_POLL_MS: z.coerce.number().int().min(1000).default(10_000),
});

export type Config = Omit<z.infer<typeof Env>, "COOKIE_SECURE" | "EMBED_WORKERS"> & { tzktUrl: string; COOKIE_SECURE: boolean; EMBED_WORKERS: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.parse(env);
  const tzktUrl =
    parsed.TZKT_URL ?? (parsed.TEZOS_NETWORK === "mainnet" ? "https://api.tzkt.io" : "https://api.shadownet.tzkt.io");
  const COOKIE_SECURE = parsed.COOKIE_SECURE ? parsed.COOKIE_SECURE === "true" : parsed.NODE_ENV === "production";
  const EMBED_WORKERS = parsed.EMBED_WORKERS ? parsed.EMBED_WORKERS === "true" : !parsed.DATABASE_URL;
  const TEZOS_RPC_URLS = parsed.TEZOS_RPC_URLS.length
    ? parsed.TEZOS_RPC_URLS
    : parsed.TEZOS_NETWORK === "mainnet"
      ? ["https://rpc.tzkt.io/mainnet", "https://mainnet.smartpy.io"]
      : ["https://rpc.shadownet.teztnets.com", "https://rpc.tzkt.io/shadownet"];
  return { ...parsed, TEZOS_RPC_URLS, tzktUrl, COOKIE_SECURE, EMBED_WORKERS };
}
