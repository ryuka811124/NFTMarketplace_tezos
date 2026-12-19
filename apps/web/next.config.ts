import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The shared package ships TypeScript source; Next compiles it with the app.
  transpilePackages: ["@terrastra/shared"],
  // Dependencies are hoisted to the monorepo root.
  turbopack: {
    root: path.join(__dirname, "../.."),
    // End-to-end tests only (e2e/run.ts): a wallet that signs without asking.
    ...(process.env.E2E_WALLET === "1" ? { resolveAlias: { "@/lib/wallets": "./e2e/wallet.ts" } } : {}),
  },
  // The tests build beside the normal output, never over it.
  ...(process.env.E2E_WALLET === "1" ? { distDir: ".next-e2e" } : {}),
};

export default nextConfig;
