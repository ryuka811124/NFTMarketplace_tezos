// The shapes the API returns and the front end renders.

export type Category = "estate" | "games" | "art";

// Style of the generated fallback artwork (shown if a photo cannot load).
export type ArtStyle =
  | "tower" | "house" | "lofts" | "mixed" | "villa"       // estate
  | "dice" | "board" | "chess" | "pass" | "avatar"        // games
  | "strata" | "bauhaus" | "solar" | "flow" | "sculpt" | "photo"; // art

export const CATEGORY_META: Record<Category, { label: string; short: string; blurb: string; color: string }> = {
  estate: {
    label: "Real Estate",
    short: "Estate",
    blurb: "Fractional property interests issued as FA2 tokens. Each property sits in its own SPV, and rent is paid on-chain.",
    color: "var(--sand)",
  },
  games: {
    label: "Games",
    short: "Games",
    blurb: "Avatars, dice, boards, chess sets and season passes you can use in Liquen Arena matches.",
    color: "var(--violet)",
  },
  art: {
    label: "Art",
    short: "Art",
    blurb: "Generative editions, 3D sculpture, photography and 1/1s, with TZIP-21 provenance and royalties on every resale.",
    color: "var(--brand)",
  },
};

export interface EstateInfo {
  location: string;
  /** Where it is on a map. */
  at?: { lat: number; lng: number };
  type: string;
  valuationUsd: number;
  targetYield: number;
  minInvestUsd: number;
  unitPriceUsd: number;
  totalUnits: number;
  fundedPct: number;
  spv: string;
  distributions: string;
  occupancy: number;
}

export interface GameInfo {
  game: string;
  utility: string;
}

/** Trading figures over one period. `change` is the floor's move in percent. */
export interface PeriodStats {
  vol: number; // tez
  sales: number;
  change: number;
}
export type Period = "1h" | "1d" | "7d" | "30d";

export interface Collection {
  slug: string;
  name: string;
  category: Category;
  style: ArtStyle;
  palette: string[];
  /** Banner photo id (see lib/photos.ts). */
  cover: string;
  creator: string;
  creatorAddr: string;
  verified: boolean;
  description: string;
  contract: string;
  supply: number;
  owners: number;
  floor: number;      // tez
  floorChange: number; // % 1d
  topOffer: number;   // tez
  vol1d: number;      // tez
  volTotal: number;   // tez
  sales1d: number;
  listedPct: number;
  royalty: number;    // %
  spark: number[];
  periods: Record<Period, PeriodStats>;
  badge?: "new" | "hot";
  estate?: EstateInfo;
  game?: GameInfo;
  traitSpec: Record<string, string[]>;
  itemNoun: string;
  /** A real contract followed by the indexer, rather than demo data. */
  onChain: boolean;
}

export interface Trait {
  type: string;
  value: string;
  rarity: number; // % of supply
}

/** The cheapest open listing of a token: what a buyer's operation refers to. */
export interface ListingRef {
  /** The marketplace contract, or "demo" for seeded listings. */
  marketplace: string;
  id: number;
  seller: string;
  /** Units for sale at this price. */
  amount: number;
}

export interface Item {
  key: string; // slug:id
  id: number;
  slug: string;
  name: string;
  seed: number;
  /** Image reference: an ipfs:// URI, or a photo id in the demo. */
  photo: string;
  traits: Trait[];
  price: number | null;
  lastSale: number | null;
  topOffer: number | null;
  owner: string;
  rank: number;
  likes: number;
  endsInH: number;
  units?: number;
  listing?: ListingRef;
}

export type ActivityKind = "sale" | "list" | "offer" | "transfer" | "mint";

export interface Activity {
  id: number;
  /** ISO time. */
  ts: string;
  /** Units moved, for editions. */
  amount: number;
  item: { name: string; photo: string; seed: number; hint?: string };
  kind: ActivityKind;
  slug: string;
  itemId: number;
  price: number | null;
  from: string;
  to: string;
  /** A sale that looks like wash trading: not part of volume. */
  excluded?: true;
  agoMin: number;
}

export interface Drop {
  slug: string;
  name: string;
  creator: string;
  category: Category;
  style: ArtStyle;
  palette: string[];
  price: number;
  supply: number;
  minted: number;
  startsInSec: number; // <=0 means live
  photo: string;
  blurb: string;
  perWallet: number;
  endsInSec?: number;
  /** Set for real drops: what a mint operation refers to. */
  sale?: {
    contract: string;
    dropId: number;
    token: string;
    tokenId: number;
    collection: string | null;
    /** A mint needs a permit from the API, which only a wallet that passes its checks gets. */
    guarded: boolean;
  };
}
