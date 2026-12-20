import path from "node:path";
import type { NextConfig } from "next";

const SECURITY = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Wallets that are web pages open in a window of their own and have to answer this one.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The tests and scripts also use the API's code, which the image does not have.
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // The Content Security Policy is in proxy.ts: it differs for every answer.
  headers: async () => [{ source: "/:path*", headers: SECURITY }],
  // The container image (Dockerfile) takes only the files that are used.
  ...(process.env.NEXT_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  outputFileTracingRoot: path.join(__dirname, "../.."),
  serverExternalPackages: ["@sentry/node"],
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
