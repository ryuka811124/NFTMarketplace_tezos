// Client for the Terrastra API. Requests carry the session cookie, which the
// API sets after a wallet signs in. With no API_URL configured, every call
// throws ApiUnavailable and the site keeps working on its demo data.

import type { Activity, Collection, Drop, Item } from "@terrastra/shared";
import { API_URL } from "./chain";

export class ApiUnavailable extends Error {
  constructor() {
    super("The Terrastra API is not configured");
  }
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const apiEnabled = () => API_URL !== "";

async function call<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  if (!apiEnabled()) throw new ApiUnavailable();
  const res = await fetch(`${API_URL}${path}`, {
    method,
    credentials: "include",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? `request failed (${res.status})`);
  return data as T;
}

/* ---------------------------------------------------------------- Account */

export interface Profile {
  address: string;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  links: { website?: string; x?: string; instagram?: string };
}

export interface Me {
  profile: Profile;
  watchlist: string[];
  likes: string[];
}

export const api = {
  nonce: (address: string) => call<{ nonce: string; message: string; expiresAt: string }>("POST", "/v1/auth/nonce", { address }),
  verify: (b: { address: string; nonce: string; publicKey: string; signature: string }) =>
    call<{ address: string; expiresAt: string }>("POST", "/v1/auth/verify", b),
  logout: () => call<{ ok: true }>("POST", "/v1/auth/logout"),
  me: () => call<Me>("GET", "/v1/me"),
  saveProfile: (p: Partial<Omit<Profile, "address">>) => call<{ profile: Profile }>("PUT", "/v1/me/profile", p),
  watch: (slug: string, on: boolean) => call<{ ok: true }>(on ? "PUT" : "DELETE", `/v1/me/watchlist/${encodeURIComponent(slug)}`),
  like: (key: string, on: boolean) => {
    const [slug, id] = key.split(":");
    return call<{ likes: number }>(on ? "PUT" : "DELETE", `/v1/me/likes/${encodeURIComponent(slug)}/${Number(id)}`);
  },

  /* ------------------------------------------------------------- Catalogue */
  collections: (q: { category?: Collection["category"] } = {}) =>
    call<{ collections: Collection[] }>("GET", `/v1/collections${q.category ? `?category=${q.category}` : ""}`),
  collection: (slug: string) => call<{ collection: Collection }>("GET", `/v1/collections/${encodeURIComponent(slug)}`),
  items: (slug: string, limit = 200) =>
    call<{ items: Item[]; total: number; nextOffset: number | null }>("GET", `/v1/collections/${encodeURIComponent(slug)}/items?sort=id&limit=${limit}`),
  activity: (q: { collection?: string; limit?: number } = {}) =>
    call<{ activity: Activity[]; nextBefore: number | null }>(
      "GET",
      `/v1/activity?limit=${q.limit ?? 30}${q.collection ? `&collection=${encodeURIComponent(q.collection)}` : ""}`,
    ),
  drops: () => call<{ drops: Drop[] }>("GET", "/v1/drops"),
};
