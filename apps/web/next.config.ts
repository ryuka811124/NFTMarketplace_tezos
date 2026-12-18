import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The shared package ships TypeScript source; Next compiles it with the app.
  transpilePackages: ["@terrastra/shared"],
  // Dependencies are hoisted to the monorepo root.
  turbopack: { root: path.join(__dirname, "../..") },
};

export default nextConfig;
