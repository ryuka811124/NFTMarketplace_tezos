import { z } from "zod";

const Env = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default("0.0.0.0"),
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
});

export type Config = z.infer<typeof Env> & { tzktUrl: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.parse(env);
  const tzktUrl =
    parsed.TZKT_URL ?? (parsed.TEZOS_NETWORK === "mainnet" ? "https://api.tzkt.io" : "https://api.shadownet.tzkt.io");
  return { ...parsed, tzktUrl };
}
