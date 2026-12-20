// Database schema. Tables fed by the chain (tokens, holdings, listings, offers,
// activity) are written only by the indexer; the API reads them. Amounts are
// stored in mutez (1 tez = 1,000,000 mutez), the unit contracts use.

import type { JobKind } from "../jobs";
import type { Pin } from "../media/pin";
import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  pgView,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { ArtStyle, Category, EstateInfo, GameInfo } from "@terrastra/shared";

const mutez = (name: string) => bigint(name, { mode: "number" });
const tokenId = (name: string) => bigint(name, { mode: "number" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** Presentation fields the chain does not hold, edited by the team. */
export interface CollectionDisplay {
  style: ArtStyle;
  palette: string[];
  cover: string;
  itemNoun: string;
  traitSpec: Record<string, string[]>;
  badge?: "new" | "hot";
  estate?: EstateInfo;
  game?: GameInfo;
}

/**
 * What our team decided about a collection or an item. "delisted": shown, but
 * not for sale here. "hidden": not shown at all.
 */
export type Moderation = "ok" | "delisted" | "hidden";
const moderation = () => text("moderation").$type<Moderation>().notNull().default("ok");

export const collections = pgTable("collections", {
  slug: text("slug").primaryKey(),
  contract: text("contract").notNull().unique(),
  name: text("name").notNull(),
  category: text("category").$type<Category>().notNull(),
  creator: text("creator").notNull(),
  creatorAddr: text("creator_addr").notNull(),
  verified: boolean("verified").notNull().default(false),
  description: text("description").notNull().default(""),
  supply: integer("supply").notNull(),
  royaltyPct: doublePrecision("royalty_pct").notNull().default(0),
  display: jsonb("display").$type<CollectionDisplay>().notNull(),
  /** Followed by the chain indexer. Demo collections are not. */
  indexed: boolean("indexed").notNull().default(false),
  moderation: moderation(),
  createdAt: createdAt(),
});

/** Market figures refreshed by the stats job. Floor and top offer are live. */
export const collectionStats = pgTable("collection_stats", {
  slug: text("slug").primaryKey().references(() => collections.slug, { onDelete: "cascade" }),
  floorChangePct: doublePrecision("floor_change_pct").notNull().default(0),
  vol1dMutez: mutez("vol_1d_mutez").notNull().default(0),
  volTotalMutez: mutez("vol_total_mutez").notNull().default(0),
  sales1d: integer("sales_1d").notNull().default(0),
  owners: integer("owners").notNull().default(0),
  listedPct: doublePrecision("listed_pct").notNull().default(0),
  /** Daily floor prices in tez, oldest first, for sparklines. */
  spark: jsonb("spark").$type<number[]>().notNull().default(sql`'[]'::jsonb`),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One row per collection and UTC day. Charts and 7d/30d figures read this. */
export const collectionStatsDaily = pgTable(
  "collection_stats_daily",
  {
    slug: text("slug").notNull().references(() => collections.slug, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    floorMutez: mutez("floor_mutez"),
    volMutez: mutez("vol_mutez").notNull().default(0),
    sales: integer("sales").notNull().default(0),
    owners: integer("owners").notNull().default(0),
    listedPct: doublePrecision("listed_pct").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.slug, t.day] })],
);

export interface TokenTrait {
  type: string;
  value: string;
  rarity: number;
}

export const tokens = pgTable(
  "tokens",
  {
    contract: text("contract").notNull().references(() => collections.contract, { onDelete: "cascade" }),
    tokenId: tokenId("token_id").notNull(),
    name: text("name").notNull(),
    seed: bigint("seed", { mode: "number" }).notNull().default(0),
    /** Image reference: an Unsplash photo id in the demo, an ipfs:// URI on-chain. */
    media: text("media").notNull(),
    metadataUri: text("metadata_uri"),
    traits: jsonb("traits").$type<TokenTrait[]>().notNull().default(sql`'[]'::jsonb`),
    rank: integer("rank").notNull().default(0),
    units: integer("units"),
    description: text("description"),
    /** The full artwork; `media` is the image shown for it. */
    artifactUri: text("artifact_uri"),
    mime: text("mime"),
    creator: text("creator"),
    royaltyBps: integer("royalty_bps"),
    maxSupply: bigint("max_supply", { mode: "number" }),
    /** The creator has frozen the metadata. */
    frozen: boolean("frozen").notNull().default(false),
    likes: integer("likes").notNull().default(0),
    lastSaleMutez: mutez("last_sale_mutez"),
    moderation: moderation(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.contract, t.tokenId] })],
);

export const holdings = pgTable(
  "holdings",
  {
    contract: text("contract").notNull(),
    tokenId: tokenId("token_id").notNull(),
    owner: text("owner").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.contract, t.tokenId, t.owner] }), index("holdings_owner_idx").on(t.owner)],
);

export const listings = pgTable(
  "listings",
  {
    /** The marketplace contract that holds the listing ("demo" for seeded data). */
    marketplace: text("marketplace").notNull(),
    /** The listing id inside that contract. */
    id: bigint("id", { mode: "number" }).notNull(),
    contract: text("contract").notNull(),
    tokenId: tokenId("token_id").notNull(),
    seller: text("seller").notNull(),
    priceMutez: mutez("price_mutez").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull().default(1),
    status: text("status").$type<"active" | "sold" | "cancelled">().notNull().default("active"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    opHash: text("op_hash"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.marketplace, t.id] }), index("listings_token_idx").on(t.contract, t.tokenId, t.status)],
);

export const offers = pgTable(
  "offers",
  {
    marketplace: text("marketplace").notNull(),
    id: bigint("id", { mode: "number" }).notNull(),
    kind: text("kind").$type<"item" | "collection" | "trait">().notNull(),
    contract: text("contract").notNull(),
    /** Set for item offers only. */
    tokenId: tokenId("token_id"),
    /** Set for trait offers only. */
    tokenIds: jsonb("token_ids").$type<number[]>(),
    /** How the bidder chose those tokens, in words ("Material: Jade"). */
    criteria: text("criteria"),
    bidder: text("bidder").notNull(),
    priceMutez: mutez("price_mutez").notNull(),
    status: text("status").$type<"active" | "accepted" | "cancelled">().notNull().default("active"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    opHash: text("op_hash"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.marketplace, t.id] }),
    index("offers_token_idx").on(t.contract, t.tokenId, t.status),
    index("offers_bidder_idx").on(t.bidder),
  ],
);

export type SaleFlag = "self_trade" | "round_trip" | "same_wallets" | "same_funder" | "far_above_floor";

export const activity = pgTable(
  "activity",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    opHash: text("op_hash").notNull(),
    level: integer("level").notNull().default(0),
    ts: timestamp("ts", { withTimezone: true }).notNull(),
    kind: text("kind").$type<"sale" | "list" | "offer" | "transfer" | "mint">().notNull(),
    contract: text("contract").notNull(),
    tokenId: tokenId("token_id").notNull(),
    fromAddr: text("from_addr").notNull(),
    toAddr: text("to_addr").notNull(),
    /** For a sale, the price of one unit; the sale's total is price × amount. */
    priceMutez: mutez("price_mutez"),
    amount: integer("amount").notNull().default(1),
    /** XTZ/USD at the time, so USD history needs no later lookup. */
    xtzUsd: doublePrecision("xtz_usd"),
    /** Why a sale looks like wash trading (src/wash.ts). */
    flag: text("flag").$type<SaleFlag>(),
    /** Left out of volume, sales counts and rankings. */
    excluded: boolean("excluded").notNull().default(false),
    /** The admin who decided; the detector then leaves the sale alone. */
    reviewedBy: text("reviewed_by"),
  },
  (t) => [index("activity_contract_ts_idx").on(t.contract, t.ts), index("activity_ts_idx").on(t.ts)],
);

export const drops = pgTable("drops", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  creator: text("creator").notNull(),
  category: text("category").$type<Category>().notNull(),
  /** The token being sold, and the drop's id in the drops contract. Empty for demo drops. */
  contract: text("contract"),
  tokenId: tokenId("token_id"),
  serial: boolean("serial").notNull().default(false),
  dropsContract: text("drops_contract"),
  dropId: bigint("drop_id", { mode: "number" }),
  active: boolean("active").notNull().default(true),
  priceMutez: mutez("price_mutez").notNull(),
  supply: integer("supply").notNull(),
  minted: integer("minted").notNull().default(0),
  perWallet: integer("per_wallet").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  media: text("media").notNull(),
  blurb: text("blurb").notNull().default(""),
  display: jsonb("display").$type<{ style: ArtStyle; palette: string[] }>().notNull(),
  /** The public key that signs permits to mint (src/permits.ts). Without one, anybody can mint. */
  guard: text("guard"),
});

/** Who was given a permit for a guarded drop. */
export const dropPermits = pgTable(
  "drop_permits",
  {
    drop: text("drop")
      .notNull()
      .references(() => drops.slug, { onDelete: "cascade" }),
    address: text("address").notNull(),
    /** A keyed hash of the network address, to count wallets and for nothing else. Dropped after 30 days. */
    source: text("source").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.drop, t.address] }), index("drop_permits_source_idx").on(t.drop, t.source)],
);

/** Files people uploaded, named by their IPFS CID. The bytes are in the blob store. */
export const media = pgTable(
  "media",
  {
    cid: text("cid").primaryKey(),
    kind: text("kind").$type<"image" | "metadata">().notNull(),
    mime: text("mime").notNull(),
    bytes: integer("bytes").notNull(),
    width: integer("width"),
    height: integer("height"),
    /** 64-bit perceptual hash in hex (see media/images.ts). */
    phash: text("phash"),
    uploader: text("uploader").notNull(),
    /** "blocked" files are not served, and look-alikes are refused. */
    status: text("status").$type<"ok" | "blocked">().notNull().default("ok"),
    /** Where it is pinned. Empty until it is used in a token. */
    pins: jsonb("pins").$type<Pin[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [index("media_uploader_idx").on(t.uploader)],
);

/** A copy of the on-chain registry of verified addresses, kept by the indexer. */
export const allowlist = pgTable("allowlist", {
  address: text("address").primaryKey(),
  tier: integer("tier").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  blocked: boolean("blocked").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Rent payouts, from the rent contract's events. */
export const rentDistributions = pgTable(
  "rent_distributions",
  {
    rentContract: text("rent_contract").notNull(),
    id: bigint("id", { mode: "number" }).notNull(),
    contract: text("contract").notNull(),
    tokenId: tokenId("token_id").notNull(),
    period: text("period").notNull(),
    snapshotLevel: integer("snapshot_level").notNull(),
    totalMutez: mutez("total_mutez").notNull(),
    status: text("status").$type<"open" | "final" | "cancelled" | "closed">().notNull().default("open"),
    deadline: timestamp("deadline", { withTimezone: true }).notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    xtzUsd: doublePrecision("xtz_usd"),
    opHash: text("op_hash"),
  },
  (t) => [primaryKey({ columns: [t.rentContract, t.id] }), index("rent_distributions_contract_idx").on(t.contract)],
);

export const rentShares = pgTable(
  "rent_shares",
  {
    rentContract: text("rent_contract").notNull(),
    distributionId: bigint("distribution_id", { mode: "number" }).notNull(),
    holder: text("holder").notNull(),
    amountMutez: mutez("amount_mutez").notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.rentContract, t.distributionId, t.holder] }), index("rent_shares_holder_idx").on(t.holder)],
);

/** XTZ/USD by the minute, from the price service (src/rates.ts). */
export const xtzUsdRates = pgTable("xtz_usd_rates", {
  ts: timestamp("ts", { withTimezone: true }).primaryKey(),
  usd: doublePrecision("usd").notNull(),
});

/**
 * What an issuer reports about a property: appraisals, occupancy, the next
 * payout, and prices of the neighbourhood. The newest row with a value counts.
 */
export const propertyUpdates = pgTable(
  "property_updates",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    slug: text("slug").notNull().references(() => collections.slug, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    valuationUsd: doublePrecision("valuation_usd"),
    occupancyPct: doublePrecision("occupancy_pct"),
    nextPayout: date("next_payout", { mode: "string" }),
    /** Around the property: rent for a square metre each month, and empty homes. */
    areaRentUsd: doublePrecision("area_rent_usd"),
    areaVacancyPct: doublePrecision("area_vacancy_pct"),
    /** Who says so: the appraiser, or the source of the market figures. */
    source: text("source").notNull(),
    by: text("by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("property_updates_slug_idx").on(t.slug, t.day)],
);

export const DOCUMENT_KINDS = ["agreement", "appraisal", "title", "lease", "insurance", "report", "other"] as const;

/** Files of a property's data room. Stored encrypted, outside IPFS. */
export const documents = pgTable(
  "documents",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    slug: text("slug").notNull().references(() => collections.slug, { onDelete: "cascade" }),
    title: text("title").notNull(),
    kind: text("kind").$type<(typeof DOCUMENT_KINDS)[number]>().notNull(),
    /** Who may open it: everyone, verified investors, or holders of units. */
    access: text("access").$type<"public" | "verified" | "holders">().notNull(),
    mime: text("mime").notNull(),
    bytes: integer("bytes").notNull(),
    /** Of the original file, to compare with the hash in the property contract. */
    sha256: text("sha256").notNull(),
    blob: text("blob").notNull(),
    by: text("by").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("documents_slug_idx").on(t.slug)],
);

/** Who opened which document, and when. */
export const documentReads = pgTable(
  "document_reads",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    documentId: bigint("document_id", { mode: "number" }).notNull().references(() => documents.id, { onDelete: "cascade" }),
    /** Null for a visitor who is not signed in, on a public document. */
    address: text("address"),
    createdAt: createdAt(),
  },
  (t) => [index("document_reads_idx").on(t.documentId, t.id)],
);

/**
 * Identity checks. Only the outcome is kept: names and papers stay with the
 * provider. The flag that counts is the one in the on-chain registry.
 */
export const kycChecks = pgTable(
  "kyc_checks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    address: text("address").notNull(),
    provider: text("provider").$type<"persona" | "manual">().notNull(),
    /** The provider's number for this check. */
    reference: text("reference").unique(),
    status: text("status").$type<"pending" | "approved" | "rejected">().notNull().default("pending"),
    tier: integer("tier").notNull().default(1),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** The operation that wrote it to the registry. */
    opHash: text("op_hash"),
    createdAt: createdAt(),
  },
  (t) => [index("kyc_checks_address_idx").on(t.address, t.id), uniqueIndex("kyc_checks_pending_idx").on(t.address).where(sql`status = 'pending'`)],
);

/* --------------------------------------------------- Accounts and sign-in */

/** One-time sign-in challenges. A nonce is used once and expires quickly. */
export const authNonces = pgTable("auth_nonces", {
  nonce: text("nonce").primaryKey(),
  address: text("address").notNull(),
  message: text("message").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** Sessions hold only a SHA-256 of the cookie token, never the token itself. */
export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    address: text("address").notNull(),
    userAgent: text("user_agent"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_address_idx").on(t.address)],
);

export interface ProfileLinks {
  website?: string;
  x?: string;
  instagram?: string;
}

export interface Exhibition {
  title: string;
  place: string;
  year: number;
  url?: string;
}

export const profiles = pgTable("profiles", {
  address: text("address").primaryKey(),
  displayName: text("display_name"),
  bio: text("bio"),
  avatarUrl: text("avatar_url"),
  links: jsonb("links").$type<ProfileLinks>().notNull().default(sql`'{}'::jsonb`),
  /** An artist's shows, as they tell them. */
  exhibitions: jsonb("exhibitions").$type<Exhibition[]>().notNull().default(sql`'[]'::jsonb`),
  /** Set after our team checked who this is. */
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const watchlist = pgTable(
  "watchlist",
  {
    address: text("address").notNull(),
    slug: text("slug").notNull().references(() => collections.slug, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.address, t.slug] })],
);

export const likes = pgTable(
  "likes",
  {
    address: text("address").notNull(),
    contract: text("contract").notNull(),
    tokenId: tokenId("token_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.address, t.contract, t.tokenId] })],
);

/* ------------------------------------------------------------- Moderation */

/** Addresses that may not use the site: banned by us, or on a sanctions list. */
export const blockedAddresses = pgTable("blocked_addresses", {
  address: text("address").primaryKey(),
  source: text("source").$type<"admin" | "sanctions">().notNull(),
  reason: text("reason").notNull().default(""),
  by: text("by"),
  createdAt: createdAt(),
});

export interface CaseTarget {
  slug?: string;
  tokenId?: number;
  address?: string;
}

/** Work for our team: reports, requests for a verified badge, and properties to issue. */
export const cases = pgTable(
  "cases",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    kind: text("kind").$type<"report" | "verify" | "issuer">().notNull(),
    openedBy: text("opened_by").notNull(),
    target: jsonb("target").$type<CaseTarget>().notNull(),
    /** The target in one string, so that nobody opens the same case twice. */
    targetKey: text("target_key").notNull(),
    reason: text("reason").notNull(),
    details: text("details").notNull().default(""),
    links: jsonb("links").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** What an applicant filled in. */
    data: jsonb("data").$type<Record<string, string | number>>(),
    status: text("status").$type<"open" | "upheld" | "rejected">().notNull().default("open"),
    note: text("note"),
    closedBy: text("closed_by"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("cases_open_once_idx").on(t.kind, t.openedBy, t.targetKey).where(sql`status = 'open'`),
    index("cases_queue_idx").on(t.status, t.kind, t.id),
    index("cases_target_idx").on(t.targetKey),
  ],
);

/** Every decision by an admin. Never changed or deleted. */
export const adminLog = pgTable("admin_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  admin: text("admin").notNull(),
  action: text("action").notNull(),
  target: text("target").notNull(),
  note: text("note").notNull().default(""),
  createdAt: createdAt(),
});

/** What the chain says about a wallet's beginnings. */
export const wallets = pgTable("wallets", {
  address: text("address").primaryKey(),
  firstSeen: timestamp("first_seen", { withTimezone: true }),
  /** Who sent it tez first. */
  funder: text("funder"),
  /** The funder is a service many people use, such as an exchange. */
  funderShared: boolean("funder_shared").notNull().default(false),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
});

const allowed = (contract: SQL, tokenId: SQL, who: SQL) => sql`status = 'active' AND (expires_at IS NULL OR expires_at > now())
  AND NOT EXISTS (SELECT 1 FROM blocked_addresses b WHERE b.address = ${who})
  AND NOT EXISTS (SELECT 1 FROM collections c WHERE c.contract = ${contract} AND c.moderation <> 'ok')
  AND NOT EXISTS (SELECT 1 FROM tokens t WHERE t.contract = ${contract} AND t.token_id = ${tokenId} AND t.moderation <> 'ok')`;

/** Listings a visitor may buy. Read this, not the table, for anything shown as for sale. */
export const liveListings = pgView("live_listings").as((qb) =>
  qb.select().from(listings).where(allowed(sql.raw("listings.contract"), sql.raw("listings.token_id"), sql.raw("listings.seller"))),
);
/** Offers a holder may accept. */
export const liveOffers = pgView("live_offers").as((qb) =>
  qb.select().from(offers).where(allowed(sql.raw("offers.contract"), sql.raw("offers.token_id"), sql.raw("offers.bidder"))),
);

/* ------------------------------------------------------- Games and quests */

/** Matches that a partner game reports. */
export const matches = pgTable(
  "matches",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    /** The partner's key; null for demo matches. */
    keyId: bigint("key_id", { mode: "number" }).references(() => apiKeys.id),
    /** The partner's own number for it, so that nothing counts twice. */
    ref: text("ref").notNull(),
    game: text("game").notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("matches_ref_idx").on(t.keyId, t.ref)],
);

/** Items that a player held and used in a match. */
export const matchItems = pgTable(
  "match_items",
  {
    matchId: bigint("match_id", { mode: "number" }).notNull().references(() => matches.id, { onDelete: "cascade" }),
    contract: text("contract").notNull(),
    tokenId: tokenId("token_id").notNull(),
    address: text("address").notNull(),
    result: text("result").$type<"win" | "loss" | "draw">().notNull(),
  },
  (t) => [primaryKey({ columns: [t.matchId, t.contract, t.tokenId, t.address] }), index("match_items_token_idx").on(t.contract, t.tokenId), index("match_items_address_idx").on(t.address)],
);

/** What players have switched on in a game now. */
export const equipped = pgTable(
  "equipped",
  {
    keyId: bigint("key_id", { mode: "number" }).notNull().references(() => apiKeys.id),
    address: text("address").notNull(),
    contract: text("contract").notNull(),
    tokenId: tokenId("token_id").notNull(),
    since: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.keyId, t.address, t.contract, t.tokenId] }), index("equipped_token_idx").on(t.contract, t.tokenId)],
);

/** One place in a set: any token with these traits, or one of these tokens. */
export interface SetPiece {
  name: string;
  traits?: Record<string, string>;
  tokenIds?: number[];
}

/** Items of one collection that belong together, such as those of a season. */
export const itemSets = pgTable("item_sets", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  blurb: text("blurb").notNull().default(""),
  collection: text("collection").notNull().references(() => collections.slug, { onDelete: "cascade" }),
  pieces: jsonb("pieces").$type<SetPiece[]>().notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** One thing to do. The first five are read from the chain; "play" and "event" come from partners. */
export type QuestStep =
  | { kind: "buy" | "sell" | "mint" | "hold"; count: number; category?: Category }
  | { kind: "set"; set: string }
  | { kind: "play"; count: number }
  | { kind: "event"; event: string; count: number; label: string };

export const quests = pgTable("quests", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  blurb: text("blurb").notNull().default(""),
  /** The name of the badge it gives. Nothing with a cash value. */
  badge: text("badge").notNull(),
  steps: jsonb("steps").$type<QuestStep[]>().notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull().defaultNow(),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** What someone did on a partner's site. */
export const questEvents = pgTable(
  "quest_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    keyId: bigint("key_id", { mode: "number" }).notNull().references(() => apiKeys.id),
    ref: text("ref").notNull(),
    address: text("address").notNull(),
    event: text("event").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("quest_events_ref_idx").on(t.keyId, t.ref), index("quest_events_address_idx").on(t.address, t.event)],
);

export const questAwards = pgTable(
  "quest_awards",
  {
    quest: text("quest").notNull().references(() => quests.slug, { onDelete: "cascade" }),
    address: text("address").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.quest, t.address] }), index("quest_awards_address_idx").on(t.address)],
);

/* --------------------------------------------------------------- Journal */

export const ARTICLE_KINDS = ["interview", "feature", "guide", "news"] as const;

export const articles = pgTable("articles", {
  slug: text("slug").primaryKey(),
  kind: text("kind").$type<(typeof ARTICLE_KINDS)[number]>().notNull(),
  title: text("title").notNull(),
  summary: text("summary").notNull().default(""),
  /** Plain text with a few marks; the web app never treats it as HTML. */
  body: text("body").notNull(),
  cover: text("cover").notNull().default(""),
  author: text("author").notNull(),
  /** Collections it is about; it is linked from their pages. */
  collections: text("collections").array().notNull().default(sql`'{}'::text[]`),
  /** Null while it is a draft. */
  publishedAt: timestamp("published_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ---------------------------------------------------------------- Indexer */

/** The last fully indexed block level, per indexer. */
export const indexerState = pgTable("indexer_state", {
  name: text("name").primaryKey(),
  level: integer("level").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ---------------------------------------------------- Jobs and messages */

export const jobs = pgTable(
  "jobs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    kind: text("kind").$type<JobKind>().notNull(),
    payload: jsonb("payload").$type<object>().notNull(),
    key: text("key").unique(),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastError: text("last_error"),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("jobs_due_idx").on(t.runAt)],
);

export const TOPICS = ["offers", "sales", "alerts", "drops", "rent", "likes", "account"] as const;
export type Topic = (typeof TOPICS)[number];

export const notifications = pgTable(
  "notifications",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    address: text("address").notNull(),
    topic: text("topic").$type<Topic>().notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** A path on the site. */
    href: text("href").notNull(),
    /** What it is about, so that nobody is told the same thing twice. */
    key: text("key").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("notifications_once_idx").on(t.address, t.key), index("notifications_address_idx").on(t.address, t.id)],
);

/** Where else to send notifications. Private: never part of a public answer. */
export const contacts = pgTable("contacts", {
  address: text("address").primaryKey(),
  /** Set only once the link sent to it was opened. */
  email: text("email"),
  telegramChat: text("telegram_chat"),
  /** Topics that stay on the site only. */
  muted: jsonb("muted").$type<Topic[]>().notNull().default(sql`'[]'::jsonb`),
});

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    endpoint: text("endpoint").primaryKey(),
    address: text("address").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("push_address_idx").on(t.address)],
);

/** One-time codes that join an email address or a Telegram chat to a wallet. */
export const linkCodes = pgTable("link_codes", {
  codeHash: text("code_hash").primaryKey(),
  address: text("address").notNull(),
  kind: text("kind").$type<"email" | "telegram">().notNull(),
  target: text("target"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const alerts = pgTable(
  "alerts",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    address: text("address").notNull(),
    kind: text("kind").$type<"floor_below" | "floor_above" | "price_below" | "drop">().notNull(),
    /** A collection, or a drop for "drop". */
    slug: text("slug").notNull(),
    /** For "price_below": one item. */
    tokenId: tokenId("token_id"),
    priceMutez: mutez("price_mutez"),
    /** An alert speaks once, then waits to be switched on again. */
    active: boolean("active").notNull().default(true),
    firedAt: timestamp("fired_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("alerts_address_idx").on(t.address), index("alerts_active_idx").on(t.active, t.kind)],
);

/* -------------------------------------------------------------- Partners */

export const apiKeys = pgTable(
  "api_keys",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    address: text("address").notNull(),
    name: text("name").notNull(),
    /** The key itself is shown once and never stored. */
    keyHash: text("key_hash").notNull().unique(),
    /** Its first characters, to tell keys apart. */
    prefix: text("prefix").notNull(),
    dailyQuota: integer("daily_quota").notNull(),
    /** What our team lets this key report: "matches", or "quests:<name>" for events called <name>.*. */
    scopes: text("scopes").array().notNull().default(sql`'{}'::text[]`),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("api_keys_address_idx").on(t.address)],
);

export const apiUsage = pgTable(
  "api_usage",
  {
    keyId: bigint("key_id", { mode: "number" }).notNull().references(() => apiKeys.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    requests: integer("requests").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.keyId, t.day] })],
);

export const webhooks = pgTable(
  "webhooks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    address: text("address").notNull(),
    url: text("url").notNull(),
    /** Sealed with APP_SECRET (src/secret.ts). */
    secret: text("secret").notNull(),
    events: jsonb("events").$type<string[]>().notNull(),
    /** Only this collection, or all of them. */
    slug: text("slug"),
    active: boolean("active").notNull().default(true),
    /** Failures in a row. At 20 the webhook is switched off. */
    failures: integer("failures").notNull().default(0),
    lastStatus: text("last_status"),
    createdAt: createdAt(),
  },
  (t) => [index("webhooks_address_idx").on(t.address)],
);
