// The contract calls the site asks a wallet to sign. Pure functions, so they
// can be checked against the compiled contracts (scripts/check-calls.ts).
// Amounts are in mutez. Entrypoints and fields match contracts/*.py.

export interface Call {
  to: string;
  entrypoint: string;
  args: unknown;
  /** Tez sent with the call, in mutez. */
  mutez?: number;
}

export const mutez = (tez: number) => Math.round(tez * 1_000_000);
const iso = (d: Date | null) => (d ? d.toISOString() : null);

const operator = (fa2: string, owner: string, op: string, tokenId: number, add: boolean): Call => ({
  to: fa2,
  entrypoint: "update_operators",
  args: [{ [add ? "add_operator" : "remove_operator"]: { owner, operator: op, token_id: tokenId } }],
});

/** Buy units of one or more listings in one operation. */
export const buy = (market: string, lines: { listingId: number; amount: number; price: number }[]): Call => ({
  to: market,
  entrypoint: "buy",
  args: lines.map((l) => ({ listing_id: l.listingId, amount: l.amount })),
  mutez: lines.reduce((a, l) => a + mutez(l.price) * l.amount, 0),
});

/** List a token: let the marketplace move it, then set the price. */
export const list = (market: string, p: { fa2: string; tokenId: number; owner: string; price: number; amount: number; expiry: Date | null }): Call[] => [
  operator(p.fa2, p.owner, market, p.tokenId, true),
  { to: market, entrypoint: "list_token", args: { fa2: p.fa2, token_id: p.tokenId, price: mutez(p.price), amount: p.amount, expiry: iso(p.expiry) } },
];

export const cancelListing = (market: string, listingId: number): Call => ({ to: market, entrypoint: "cancel", args: listingId });

/** Bid on one token, on a set of tokens (a trait offer), or on the whole collection. */
export const offer = (
  market: string,
  p: { fa2: string; price: number; expiry: Date | null; tokenId?: number; tokenIds?: number[]; criteria?: string },
): Call => ({
  to: market,
  entrypoint: "offer",
  args: { fa2: p.fa2, token_id: p.tokenId ?? null, token_ids: [...new Set(p.tokenIds ?? [])].sort((a, b) => a - b), criteria: p.criteria ?? "", expiry: iso(p.expiry) },
  mutez: mutez(p.price),
});

export const cancelOffer = (market: string, offerId: number): Call => ({ to: market, entrypoint: "cancel_offer", args: offerId });

/**
 * Sell to a bidder. The marketplace may only move the token during this
 * operation, unless the owner also has it listed (keepListing): a listing needs
 * that permission to stay valid for the units that are left.
 */
export const acceptOffer = (market: string, p: { offerId: number; fa2: string; tokenId: number; owner: string; keepListing?: boolean }): Call[] => [
  operator(p.fa2, p.owner, market, p.tokenId, true),
  { to: market, entrypoint: "accept_offer", args: { offer_id: p.offerId, token_id: p.tokenId } },
  ...(p.keepListing ? [] : [operator(p.fa2, p.owner, market, p.tokenId, false)]),
];

/** Guarded drops take a mint only with a permit from the API. */
export interface Permit {
  expiry: string;
  signature: string;
}

export const mintDrop = (drops: string, p: { dropId: number; amount: number; price: number; permit?: Permit | null }): Call => ({
  to: drops,
  entrypoint: "mint",
  args: { drop_id: p.dropId, amount: p.amount, permit: p.permit ?? null },
  mutez: mutez(p.price) * p.amount,
});

const utf8Hex = (s: string) => [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Create a token in a studio collection, with its first units going to the creator. */
export const createToken = (
  studio: string,
  p: { creator: string; metadataUri: string; supply: number; mintNow: number; royaltyBps: number; royaltyReceiver?: string },
): Call => ({
  to: studio,
  entrypoint: "create",
  args: [
    {
      // $map becomes a Michelson map; see lib/tx-args.ts.
      metadata: { $map: { "": utf8Hex(p.metadataUri) } },
      max_supply: p.supply,
      royalty_receiver: p.royaltyReceiver ?? p.creator,
      royalty_bps: p.royaltyBps,
      to_: p.creator,
      amount: p.mintNow,
    },
  ],
});

/** Let the drops contract mint the sender's tokens. */
export const setMinter = (studio: string, minter: string, allowed: boolean): Call => ({ to: studio, entrypoint: "set_minter", args: { minter, allowed } });

/** Collect rent shares for a holder. */
export const claimRent = (rent: string, holder: string, ids: number[]): Call => ({ to: rent, entrypoint: "claim", args: { holder, ids } });

/** Send a token to another address. */
export const transfer = (fa2: string, p: { from: string; to: string; tokenId: number; amount: number }): Call => ({
  to: fa2,
  entrypoint: "transfer",
  args: [{ from_: p.from, txs: [{ to_: p.to, token_id: p.tokenId, amount: p.amount }] }],
});

/* ---------------------------------------------------- For our own team */

/** Pay rent in for a property: the money is held until it is shared out. */
export const openRent = (rent: string, p: { fa2: string; tokenId: number; period: string; level: number; deadline: Date; mutez: number }): Call => ({
  to: rent,
  entrypoint: "open",
  args: { token: p.fa2, token_id: p.tokenId, period: p.period, snapshot_level: p.level, deadline: p.deadline.toISOString() },
  mutez: p.mutez,
});

export const allocateRent = (rent: string, id: number, shares: { holder: string; mutez: number }[]): Call => ({
  to: rent,
  entrypoint: "allocate",
  args: { id, shares: shares.map((s) => ({ holder: s.holder, amount: s.mutez })) },
});

/** After this, holders can collect, and nothing can be changed. */
export const finalizeRent = (rent: string, id: number): Call => ({ to: rent, entrypoint: "finalize", args: id });

/** Take back a payout that was not finalized. */
export const cancelRent = (rent: string, id: number): Call => ({ to: rent, entrypoint: "cancel", args: id });

/** Set who may hold property units. Tier 0 removes an address. */
export const setInvestors = (registry: string, batch: { address: string; tier: number; expiry: string | null }[]): Call => ({ to: registry, entrypoint: "set_status", args: batch });
