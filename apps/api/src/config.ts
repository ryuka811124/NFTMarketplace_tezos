import { z } from "zod";

const Env = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default("127.0.0.1"),
  DATABASE_URL: z.string().optional().transform((v) => v || undefined),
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
  INDEXER_MARKETPLACE: z.string().optional().transform((v) => v || undefined),
  /** Marketplace fee in basis points. Must match the contract's fee_bps. */
  MARKET_FEE_BPS: z.coerce.number().int().min(0).max(1000).default(150),
  /** Record XTZ/USD from Coinbase every minute. */
  RATES_ENABLED: z.string().default("true").transform((v) => v === "true"),
  INDEXER_START_LEVEL: z.coerce.number().int().positive().optional(),
  INDEXER_POLL_MS: z.coerce.number().int().min(1000).default(10_000),
});

export type Config = Omit<z.infer<typeof Env>, "COOKIE_SECURE"> & { tzktUrl: string; COOKIE_SECURE: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.parse(env);
  const tzktUrl =
    parsed.TZKT_URL ?? (parsed.TEZOS_NETWORK === "mainnet" ? "https://api.tzkt.io" : "https://api.shadownet.tzkt.io");
  const COOKIE_SECURE = parsed.COOKIE_SECURE ? parsed.COOKIE_SECURE === "true" : parsed.NODE_ENV === "production";
  return { ...parsed, tzktUrl, COOKIE_SECURE };
}
