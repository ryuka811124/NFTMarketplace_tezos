// Runs before every page: gives it a Content Security Policy with a fresh
// nonce. Only scripts that carry the nonce run, and those that they load; a
// script somebody manages to write into a page does not. Wallet operations are
// built on these pages, so nothing from a third party is ever loaded as code.

import { NextResponse, type NextRequest } from "next/server";
import { API_URL, RPC_URLS } from "./lib/chain";
import { SENTRY_DSN } from "./lib/report";

const dev = process.env.NODE_ENV === "development";
const origin = (url: string) => new URL(url).origin;

/** Wallets on phones reach the page through these: Beacon's relays and WalletConnect. */
const WALLET_RELAYS = ["https://*.octez.io", "https://*.walletconnect.com", "https://*.walletconnect.org", "wss://*.walletconnect.com", "wss://*.walletconnect.org"];
const PRICES = ["https://api.exchange.coinbase.com", "wss://ws-feed.exchange.coinbase.com"];
const CONNECT = [origin(API_URL), origin(API_URL).replace(/^http/, "ws"), ...RPC_URLS.map(origin), ...PRICES, ...WALLET_RELAYS, ...(SENTRY_DSN ? [origin(SENTRY_DSN)] : [])];

const policy = (nonce: string) =>
  [
    "default-src 'self'",
    // React asks for eval while developing only.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Our charts and Beacon's wallet window set styles from code.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https://images.unsplash.com ${origin(API_URL)}`,
    "font-src 'self' data:",
    `connect-src 'self' ${[...new Set(CONNECT)].join(" ")}${dev ? " ws://localhost:*" : ""}`,
    `media-src 'self' blob: ${origin(API_URL)}`,
    "frame-src https://verify.walletconnect.com https://verify.walletconnect.org",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(API_URL.startsWith("https:") ? ["upgrade-insecure-requests"] : []),
    `report-uri ${API_URL}/v1/csp-reports`,
  ].join("; ");

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = policy(nonce);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  // Next.js reads the nonce from here and puts it on its own scripts.
  headers.set("content-security-policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|brand/|wallets/|sw.js|world.json|icon.png|apple-icon.png|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
