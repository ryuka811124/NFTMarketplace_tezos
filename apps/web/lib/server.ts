// API reads during server rendering. Server only.

import type { Collection } from "@terrastra/shared";
import { API_URL } from "./chain";
import type { SiteConfig } from "./api";

/** The API's address from the web server; inside a cluster it can differ from the public one. */
const BASE = (process.env.API_INTERNAL_URL || API_URL).replace(/\/$/, "");

/** Pages for every visitor are read from one address, so the API must not limit it. */
const KEY: Record<string, string> = process.env.WEB_SERVER_KEY ? { "x-web-server-key": process.env.WEB_SERVER_KEY } : {};

export class ApiDown extends Error {}

/**
 * A GET, read fresh unless `revalidate` (seconds) is given. A cached answer can
 * still be served once after it expired, so pages that our team can take down
 * are never cached. Returns null on 404, throws ApiDown if the API does not answer.
 */
export async function apiGet<T>(path: string, revalidate?: number): Promise<T | null> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { ...(revalidate ? { next: { revalidate } } : { cache: "no-store" as const }), headers: KEY, signal: AbortSignal.timeout(8000) });
  } catch (err) {
    throw new ApiDown(`the Terrastra API did not answer: ${String(err)}`);
  }
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new ApiDown(`the Terrastra API answered ${res.status}`);
  return (await res.json()) as T;
}

/** For data the page can also load in the browser: null instead of an error. */
export const apiTry = <T,>(path: string, revalidate = 15) => apiGet<T>(path, revalidate).catch(() => null);

export async function siteData() {
  const [collections, config] = await Promise.all([apiTry<{ collections: Collection[] }>("/v1/collections"), apiTry<SiteConfig>("/v1/config")]);
  return { collections: collections?.collections ?? null, config };
}
