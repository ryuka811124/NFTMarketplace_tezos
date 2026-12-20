// Client for the Terrastra API. Requests carry the session cookie, which the
// API sets after a wallet signs in. Pages read through the hooks in
// use-api.ts; the functions here change something or belong to an account.

import type { Activity, Item } from "@terrastra/shared";
import { API_URL } from "./chain";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  const file = body instanceof Blob;
  const res = await fetch(`${API_URL}${path}`, {
    method,
    credentials: "include",
    headers: body === undefined ? {} : { "content-type": file ? "application/octet-stream" : "application/json" },
    // A Blob's own type would replace the header, so send its bytes.
    body: body === undefined ? undefined : file ? await body.arrayBuffer() : JSON.stringify(body),
  });
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? `request failed (${res.status})`);
  return data as T;
}

export const get = <T,>(path: string) => call<T>("GET", path);

/* -------------------------------------------------------------- Responses */

export interface SiteConfig {
  network: "mainnet" | "shadownet";
  feeBps: number;
  contracts: {
    marketplace: string | null;
    studio: string | null;
    gameStudio: string | null;
    drops: string | null;
    registry: string | null;
    rent: string | null;
  };
  /** Largest upload, and whether tokens can be minted here (IPFS is set up). */
  media: { maxMb: number; minting: boolean };
  xtzUsd: { usd: number; at: string | null };
}

export interface Upload {
  cid: string;
  uri: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  /** Uploads by others that look the same. */
  similar: { cid: string; uploader: string }[];
}

export interface TokenDraft {
  cid: string;
  name: string;
  description: string;
  attributes: { name: string; value: string }[];
  editions: number;
  royaltyBps: number;
  tags?: string[];
  game?: string;
}

export interface Page {
  items: Item[];
  total: number;
  nextOffset: number | null;
}

export interface ListingRow {
  marketplace: string;
  id: number;
  seller: string;
  price: number;
  amount: number;
  expiresAt: string | null;
}

export interface OfferRow {
  marketplace: string;
  id: number;
  kind: "item" | "collection" | "trait";
  /** The trait a trait offer asks for, in words. */
  criteria: string | null;
  bidder: string;
  price: number;
  expiresAt: string | null;
}

/** An offer in an account's list. */
export interface AccountOffer extends OfferRow {
  slug: string;
  itemKey: string | null;
}

export interface ItemDetail {
  item: Item;
  contract: string;
  token: {
    description: string | null;
    creator: string | null;
    royaltyBps: number | null;
    maxSupply: number | null;
    frozen: boolean;
    artifactUri: string | null;
    mime: string | null;
  };
  holders: { owner: string; amount: number }[];
  listings: ListingRow[];
  offers: OfferRow[];
  priceHistory: { t: string; price: number }[];
  activity: Activity[];
}

export interface DayStats {
  day: string;
  floor: number | null;
  vol: number;
  sales: number;
  owners: number;
  listedPct: number;
}

/** Amounts are in tez, unless the name says USD. */
export interface PortfolioData {
  xtzUsd: number;
  positions: { slug: string; tokenId: number; name: string; amount: number; value: number | null; cost: number | null; costUsd: number | null; gain: number | null }[];
  totals: { value: number; cost: number; unrealised: number; unknownCost: number; realised: number; realisedUsd: number; sales: number; salesUnknownCost: number; rent: number; rentUsd: number };
  years: number[];
}

export interface HolderStats {
  holders: number;
  units: number;
  bands: { label: string; holders: number }[];
  top10Pct: number;
  top: { owner: string; units: number; pct: number }[];
}

/* -------------------------------------------------------- Notifications */

export interface Inbox {
  unread: number;
  notifications: { id: number; topic: string; title: string; body: string; href: string; read: boolean; at: string }[];
  nextBefore: number | null;
}

export interface Channels {
  /** What this server can send through: the bot's name, the push key. */
  available: { email: boolean; telegram: string | null; push: string | null };
  topics: string[];
  /** Topics that are shown on the site only. */
  muted: string[];
  email: string | null;
  emailPending: string | null;
  telegram: boolean;
  browsers: number;
}

export interface Alert {
  id: number;
  kind: "floor_below" | "floor_above" | "price_below" | "drop";
  slug: string;
  tokenId: number | null;
  price: number | null;
  active: boolean;
  firedAt: string | null;
}

export interface ApiKey {
  id: number;
  name: string;
  prefix: string;
  dailyQuota: number;
  /** What our team lets it report. */
  scopes: string[];
  usedToday: number;
  createdAt: string;
}

export interface Webhook {
  id: number;
  url: string;
  events: string[];
  slug: string | null;
  active: boolean;
  failures: number;
  lastStatus: string | null;
}

/* ---------------------------------------------------------------- Account */

export interface Profile {
  address: string;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  links: { website?: string; x?: string; instagram?: string };
  exhibitions: Exhibition[];
  /** Our team checked who this is. */
  verified: boolean;
}

/* ------------------------------------------------------------ Properties */

export interface PropertyFigures {
  appraisals: { day: string; usd: number; source: string }[];
  /** What buyers paid for a unit, times all units. */
  implied: { day: string; usd: number }[];
  valuation: { usd: number; day: string; source: string } | null;
  occupancy: { day: string; pct: number }[];
  nextPayout: string | null;
  area: { rentUsd: number | null; vacancyPct: number | null; day: string; source: string } | null;
  rent: { id: number; period: string; at: string; totalTez: number; totalUsd: number | null; perUnitUsd: number | null; holders: number; collectedPct: number; demo: boolean }[];
  yieldPct: number | null;
  paidTimes: number;
}

export interface PropertyUpdate {
  id: number;
  day: string;
  valuationUsd?: number | null;
  occupancyPct?: number | null;
  nextPayout?: string | null;
  areaRentUsd?: number | null;
  areaVacancyPct?: number | null;
  source: string;
}

export interface DataFile {
  id: number;
  title: string;
  kind: string;
  access: "public" | "verified" | "holders";
  mime: string;
  bytes: number;
  sha256: string;
  at: string;
  /** Whether you may open it. */
  open: boolean;
}

export interface RentShare {
  rentContract: string;
  id: number;
  period: string;
  slug: string;
  name: string;
  amount: number;
  deadline: string;
  claimedAt: string | null;
}

export interface Investor {
  verified: boolean;
  tier: number;
  expiresAt: string | null;
}

export interface MyKyc {
  provider: "persona" | "manual" | "demo";
  check: { status: "pending" | "approved" | "rejected"; registered: boolean; at: string } | null;
  investor: Investor;
}

export interface InvestorCheck {
  id: number;
  address: string;
  provider: string;
  status: "pending" | "approved" | "rejected";
  tier: number;
  expiresAt: string | null;
  opHash: string | null;
  createdAt: string;
  investor: Investor;
}

export interface Payout {
  id: number;
  rentContract: string;
  slug: string;
  name: string;
  tokenId: number;
  period: string;
  level: number;
  total: number;
  allocated: number;
  status: "open" | "final" | "cancelled" | "closed";
  at: string;
}

export interface PropertyApplication {
  name: string;
  description: string;
  address: string;
  spv: string;
  valuationUsd: number;
  units: number;
  yieldPct: number;
}

/* ---------------------------------------- Games, quests, artists, journal */

export interface Usage {
  matches: number;
  wins: number;
  draws: number;
  winPct: number | null;
  last30Days: number;
  players: number;
  lastPlayed: string | null;
  games: { game: string; matches: number }[];
  equippedBy: number;
  demo: boolean;
}

export interface SetPiece {
  name: string;
  traits?: Record<string, string>;
  tokenIds?: number[];
}

export interface ItemSet {
  slug: string;
  name: string;
  blurb: string;
  collection: string;
  endsAt: string | null;
  held: number;
  toComplete: number | null;
  pieces: { name: string; supply: number; held: string | null; cheapest: { key: string; price: number } | null }[];
}

export type QuestStep =
  | { kind: "buy" | "sell" | "mint" | "hold"; count: number; category?: "estate" | "games" | "art" }
  | { kind: "set"; set: string }
  | { kind: "play"; count: number }
  | { kind: "event"; event: string; count: number; label: string };

export interface QuestInput {
  name: string;
  blurb: string;
  badge: string;
  endsAt: string | null;
  steps: QuestStep[];
}

export interface Quest {
  slug: string;
  name: string;
  blurb: string;
  badge: string;
  startsAt: string;
  endsAt: string | null;
  steps: { label: string; count: number; done: number; set: string | null; source: string }[];
  complete: boolean;
  awardedAt: string | null;
}

export interface Badge {
  quest: string;
  badge: string;
  name: string;
  at: string;
}

export interface Exhibition {
  title: string;
  place: string;
  year: number;
  url?: string;
}

export interface ArtistFigures {
  works: number;
  collections: number;
  collectors: number;
  demo: boolean;
  sales: number;
  firstSales: number;
  royalties: number;
  royaltiesUsd: number;
  highestSale: number | null;
  byMonth: { month: string; royalties: number }[];
  exhibitions: Exhibition[];
}

export interface Provenance {
  creator: string;
  creatorName: string | null;
  editions: number;
  frozen: boolean;
  demo: boolean;
  steps: { kind: "mint" | "sale" | "transfer"; at: string; from: string; to: string; price: number | null; amount: number; op: string | null }[];
}

export interface ArticleCard {
  slug: string;
  kind: "interview" | "feature" | "guide" | "news";
  title: string;
  summary: string;
  cover: string;
  author: string;
  collections: string[];
  publishedAt: string | null;
}

export interface Article extends ArticleCard {
  body: string;
}

export interface AdminKey {
  id: number;
  address: string;
  name: string;
  prefix: string;
  scopes: string[];
  dailyQuota: number;
  createdAt: string;
}

/* ------------------------------------------------------------ Moderation */

export type Target = { address: string } | { slug: string; tokenId?: number };
export type ModAction = "verify" | "unverify" | "delist" | "hide" | "restore" | "block_file" | "unblock_file" | "ban" | "unban";

export interface Reputation {
  verified: boolean;
  verifiedCollections: number;
  firstSeen: string | null;
  activeHereSince: string | null;
  sold: number;
  bought: number;
  partners: number;
  created: number;
  excludedSales: number;
  upheldReports: number;
  blocked: boolean;
}

export interface MyCase {
  id: number;
  kind: "report" | "verify" | "issuer";
  target: { slug?: string; tokenId?: number; address?: string };
  reason: string;
  status: "open" | "upheld" | "rejected";
  note: string | null;
  at: string;
}

export interface AdminCase extends Omit<MyCase, "at"> {
  openedBy: string;
  details: string;
  links: string[];
  data: Record<string, string | number> | null;
  createdAt: string;
  closedBy: string | null;
  /** Other open cases about the same thing. */
  others: number;
  about: { name: string; href: string; creator?: string } | null;
}

export interface FlaggedSale {
  id: number;
  at: string;
  slug: string;
  tokenId: number;
  name: string;
  from: string;
  to: string;
  price: number;
  amount: number;
  flag: string;
  excluded: boolean;
  reviewedBy: string | null;
}

export interface Me {
  profile: Profile;
  watchlist: string[];
  likes: string[];
  /** May open /admin. */
  admin: boolean;
}

export const api = {
  nonce: (address: string) => call<{ nonce: string; message: string; expiresAt: string }>("POST", "/v1/auth/nonce", { address }),
  verify: (b: { address: string; nonce: string; publicKey: string; signature: string }) =>
    call<{ address: string; expiresAt: string }>("POST", "/v1/auth/verify", b),
  logout: () => call<{ ok: true }>("POST", "/v1/auth/logout"),
  me: () => call<Me>("GET", "/v1/me"),
  saveProfile: (p: Partial<Omit<Profile, "address" | "verified">>) => call<{ profile: Profile }>("PUT", "/v1/me/profile", p),
  watch: (slug: string, on: boolean) => call<{ ok: true }>(on ? "PUT" : "DELETE", `/v1/me/watchlist/${encodeURIComponent(slug)}`),
  like: (key: string, on: boolean) => {
    const [slug, id] = key.split(":");
    return call<{ likes: number }>(on ? "PUT" : "DELETE", `/v1/me/likes/${encodeURIComponent(slug)}/${Number(id)}`);
  },
  report: (r: { target: Target; reason: string; details: string; links: string[] }) => call<{ id: number }>("POST", "/v1/reports", r),
  askVerified: (r: { slug?: string; details: string; links: string[] }) => call<{ id: number }>("POST", "/v1/me/verification", r),
  adminClose: (id: number, b: { decision: "upheld" | "rejected"; actions: ModAction[]; note: string }) => call<{ closed: number }>("POST", `/v1/admin/cases/${id}`, b),
  adminAct: (action: ModAction, target: Target, note: string) => call("POST", "/v1/admin/actions", { action, target, note }),
  adminFlag: (id: number, excluded: boolean) => call("POST", `/v1/admin/flags/${id}`, { excluded }),
  questClaim: (slug: string) => call<{ badge: string }>("POST", `/v1/me/quests/${encodeURIComponent(slug)}/claim`),
  article: (slug: string) => call<{ article: Article }>("GET", `/v1/articles/${encodeURIComponent(slug)}`),
  articleSave: (slug: string, a: Omit<Article, "slug">) => call("PUT", `/v1/admin/articles/${encodeURIComponent(slug)}`, a),
  articleRemove: (slug: string) => call("DELETE", `/v1/admin/articles/${encodeURIComponent(slug)}`),
  setSave: (slug: string, s: { name: string; blurb: string; collection: string; endsAt: string | null; pieces: SetPiece[] }) => call<{ empty: string[] }>("PUT", `/v1/admin/sets/${slug}`, s),
  setRemove: (slug: string) => call("DELETE", `/v1/admin/sets/${slug}`),
  questSave: (slug: string, q: QuestInput) => call("PUT", `/v1/admin/quests/${slug}`, q),
  questRemove: (slug: string) => call("DELETE", `/v1/admin/quests/${slug}`),
  keyRights: (id: number, b: { scopes: string[]; dailyQuota: number }) => call("PUT", `/v1/admin/keys/${id}`, b),
  kycStart: () => call<{ url: string | null }>("POST", "/v1/me/kyc"),
  apply: (a: PropertyApplication) => call<{ id: number }>("POST", "/v1/me/applications", a),
  updateAdd: (slug: string, u: Omit<PropertyUpdate, "id">) => call("POST", `/v1/collections/${encodeURIComponent(slug)}/updates`, u),
  updateRemove: (slug: string, id: number) => call("DELETE", `/v1/collections/${encodeURIComponent(slug)}/updates/${id}`),
  documentAdd: (slug: string, d: { title: string; kind: string; access: string }, file: Blob) => call<{ id: number; sha256: string }>("POST", `/v1/collections/${encodeURIComponent(slug)}/documents?${new URLSearchParams(d)}`, file),
  documentRemove: (slug: string, id: number) => call("DELETE", `/v1/collections/${encodeURIComponent(slug)}/documents/${id}`),
  /** The address of a file, good for two minutes. */
  documentLink: async (id: number) => API_URL + (await call<{ path: string }>("POST", `/v1/documents/${id}/link`)).path,
  dropPuzzle: (slug: string) => call<{ puzzle: string; count: number; bits: number }>("POST", `/v1/drops/${slug}/puzzle`),
  dropPermit: (slug: string, b: { puzzle: string; answers: number[] }) => call<{ expiry: string; signature: string }>("POST", `/v1/drops/${slug}/permit`, b),
  adminInvestor: (id: number, b: { approved: boolean; tier: number; note: string }) => call("POST", `/v1/admin/investors/${id}`, b),
  adminCollection: (c: object) => call<{ slug: string }>("POST", "/v1/admin/collections", c),
  markRead: (ids?: number[]) => call<{ unread: number }>("POST", "/v1/me/notifications/read", ids ? { ids } : {}),
  mute: (muted: string[]) => call<{ muted: string[] }>("PUT", "/v1/me/channels", { muted }),
  emailSet: (email: string) => call<{ pending: string }>("PUT", "/v1/me/email", { email }),
  emailVerify: (code: string) => call<{ email: string }>("POST", "/v1/email/verify", { code }),
  emailRemove: () => call("DELETE", "/v1/me/email"),
  unsubscribe: (address: string, token: string) => call("POST", `/v1/email/unsubscribe?address=${encodeURIComponent(address)}&token=${encodeURIComponent(token)}`),
  telegramLink: () => call<{ url: string }>("POST", "/v1/me/telegram"),
  telegramRemove: () => call("DELETE", "/v1/me/telegram"),
  pushAdd: (s: { endpoint: string; keys: { p256dh: string; auth: string } }) => call("POST", "/v1/me/push", s),
  pushRemove: (endpoint: string) => call("DELETE", "/v1/me/push", { endpoint }),
  alertAdd: (a: { kind: Alert["kind"]; slug: string; tokenId?: number; price?: number }) => call<{ alert: Alert }>("POST", "/v1/me/alerts", a),
  alertRemove: (id: number) => call("DELETE", `/v1/me/alerts/${id}`),
  keyAdd: (name: string) => call<{ id: number; key: string }>("POST", "/v1/me/api-keys", { name }),
  keyRemove: (id: number) => call("DELETE", `/v1/me/api-keys/${id}`),
  webhookAdd: (w: { url: string; events: string[]; slug?: string }) => call<Webhook & { secret: string }>("POST", "/v1/me/webhooks", w),
  webhookRemove: (id: number) => call("DELETE", `/v1/me/webhooks/${id}`),
  webhookTest: (id: number) => call("POST", `/v1/me/webhooks/${id}/test`),
  upload: (file: Blob) => call<Upload>("POST", "/v1/media", file),
  /** Pins the picture and its metadata. Returns the URI for the token. */
  metadata: (d: TokenDraft) => call<{ uri: string }>("POST", "/v1/metadata", d),
};
