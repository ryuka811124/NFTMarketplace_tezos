// What each contract event changes in the database. The payloads match the
// events in contracts/*.py. TzKT decodes records to JSON objects keyed by field
// name; nats, mutez and timestamps arrive as strings, sets as arrays, and an
// empty option as null.
//
// An event only counts if it comes from the contract with that role: any other
// contract could emit an event called "buy".

import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { activity, allowlist, collections, drops, listings, offers, rentDistributions, rentShares, tokens } from "../db/schema";
import type { TzktEvent } from "./tzkt";

/** Terrastra's own contracts. */
export interface ContractRoles {
  marketplace?: string;
  drops?: string;
  registry?: string;
  rent?: string;
}

type Nat = string | number;
export interface ListEvent { listing_id: Nat; fa2: string; token_id: Nat; seller: string; price: Nat; amount: Nat; expiry: string | null }
export interface ListingIdEvent { listing_id: Nat }
export interface BuyEvent { listing_id: Nat; buyer: string; amount: Nat; price: Nat }
export interface OfferEvent { offer_id: Nat; fa2: string; token_id: Nat | null; token_ids?: Nat[]; criteria?: string; bidder: string; price: Nat; expiry: string | null }
export interface OfferIdEvent { offer_id: Nat }
export interface AcceptEvent { offer_id: Nat; seller: string; token_id: Nat }
export interface CreateEvent { token_id: Nat; creator: string; max_supply: Nat; royalty_receiver: string; royalty_bps: Nat }
export interface DropEvent { drop_id: Nat; fa2: string; token_id: Nat; serial: boolean; price: Nat; supply: Nat; per_wallet: Nat; start: string; end: string | null; receiver: string; guard?: string | null }
export interface DropMintEvent { drop_id: Nat; buyer: string; amount: Nat; price: Nat; first_token_id: Nat }
export interface StatusEvent { address: string; tier: Nat; expiry: string | null }
export interface RentOpenEvent { id: Nat; token: string; token_id: Nat; period: string; snapshot_level: Nat; total: Nat; deadline: string }
export interface RentShareEvent { id: Nat; holder: string; amount: Nat }

const num = (v: Nat | null | undefined) => (v == null ? null : Number(v));
const date = (v: string | null | undefined) => (v ? new Date(v) : null);

export interface EventContext {
  opHash: (x: TzktEvent) => string;
  /** XTZ/USD by level. */
  quotes: Map<number, number>;
  /** FA2 contracts whose tokens are indexed. */
  indexed: Set<string>;
  roles: ContractRoles;
}

export interface EventResult {
  /** Operations already recorded as sales. */
  saleOps: Set<string>;
  /** What was paid per unit in operations that mint. */
  mintPrices: Map<string, { priceMutez: number; xtzUsd: number | null }>;
}

export async function applyEvents(db: Db, rows: TzktEvent[], ctx: EventContext): Promise<EventResult> {
  const out: EventResult = { saleOps: new Set(), mintPrices: new Map() };
  for (const e of rows) {
    const from = e.contract.address;
    if (from === ctx.roles.marketplace) await marketplaceEvent(db, e, ctx, out);
    else if (from === ctx.roles.drops) await dropsEvent(db, e, ctx, out);
    else if (from === ctx.roles.registry) await registryEvent(db, e);
    else if (from === ctx.roles.rent) await rentEvent(db, e, ctx);
    else if (ctx.indexed.has(from)) await collectionEvent(db, e);
  }
  return out;
}

/* ------------------------------------------------------------ Marketplace */

const listingKey = (e: TzktEvent, id: Nat) => and(eq(listings.marketplace, e.contract.address), eq(listings.id, num(id)!));
const offerKey = (e: TzktEvent, id: Nat) => and(eq(offers.marketplace, e.contract.address), eq(offers.id, num(id)!));

async function marketplaceEvent(db: Db, e: TzktEvent, ctx: EventContext, out: EventResult) {
  const hash = ctx.opHash(e);
  const base = { opHash: hash, level: e.level, ts: new Date(e.timestamp) };
  switch (e.tag) {
    case "list": {
      const p = e.payload as ListEvent;
      await db
        .insert(listings)
        .values({
          marketplace: e.contract.address,
          id: num(p.listing_id)!,
          contract: p.fa2,
          tokenId: num(p.token_id)!,
          seller: p.seller,
          priceMutez: num(p.price)!,
          amount: num(p.amount)!,
          expiresAt: date(p.expiry),
          opHash: hash,
          createdAt: base.ts,
        })
        .onConflictDoNothing();
      if (ctx.indexed.has(p.fa2)) {
        await db.insert(activity).values({ ...base, kind: "list", contract: p.fa2, tokenId: num(p.token_id)!, fromAddr: p.seller, toAddr: "", priceMutez: num(p.price), amount: num(p.amount)! });
      }
      break;
    }
    case "cancel": {
      const p = e.payload as ListingIdEvent;
      await db.update(listings).set({ status: "cancelled" }).where(listingKey(e, p.listing_id));
      break;
    }
    case "buy": {
      const p = e.payload as BuyEvent;
      const [l] = await db.select().from(listings).where(listingKey(e, p.listing_id));
      if (!l) break;
      const left = l.amount - num(p.amount)!;
      await db
        .update(listings)
        .set(left > 0 ? { amount: left } : { amount: 0, status: "sold" })
        .where(listingKey(e, p.listing_id));
      await db.update(tokens).set({ lastSaleMutez: num(p.price) }).where(and(eq(tokens.contract, l.contract), eq(tokens.tokenId, l.tokenId)));
      await db.insert(activity).values({
        ...base,
        kind: "sale",
        contract: l.contract,
        tokenId: l.tokenId,
        fromAddr: l.seller,
        toAddr: p.buyer,
        priceMutez: num(p.price),
        amount: num(p.amount)!,
        xtzUsd: ctx.quotes.get(e.level) ?? null,
      });
      out.saleOps.add(hash);
      break;
    }
    case "offer": {
      const p = e.payload as OfferEvent;
      const tokenId = num(p.token_id);
      const tokenIds = (p.token_ids ?? []).map(Number);
      await db
        .insert(offers)
        .values({
          marketplace: e.contract.address,
          id: num(p.offer_id)!,
          kind: tokenId != null ? "item" : tokenIds.length ? "trait" : "collection",
          contract: p.fa2,
          tokenId,
          tokenIds: tokenIds.length ? tokenIds : null,
          criteria: p.criteria?.slice(0, 200) || null,
          bidder: p.bidder,
          priceMutez: num(p.price)!,
          expiresAt: date(p.expiry),
          opHash: hash,
          createdAt: base.ts,
        })
        .onConflictDoNothing();
      if (tokenId != null && ctx.indexed.has(p.fa2)) {
        await db.insert(activity).values({ ...base, kind: "offer", contract: p.fa2, tokenId, fromAddr: p.bidder, toAddr: "", priceMutez: num(p.price) });
      }
      break;
    }
    case "cancel_offer": {
      const p = e.payload as OfferIdEvent;
      await db.update(offers).set({ status: "cancelled" }).where(offerKey(e, p.offer_id));
      break;
    }
    case "accept_offer": {
      const p = e.payload as AcceptEvent;
      const [o] = await db.update(offers).set({ status: "accepted" }).where(offerKey(e, p.offer_id)).returning();
      if (!o) break;
      const tokenId = num(p.token_id)!;
      await db.update(tokens).set({ lastSaleMutez: o.priceMutez }).where(and(eq(tokens.contract, o.contract), eq(tokens.tokenId, tokenId)));
      await db.insert(activity).values({
        ...base,
        kind: "sale",
        contract: o.contract,
        tokenId,
        fromAddr: p.seller,
        toAddr: o.bidder,
        priceMutez: o.priceMutez,
        xtzUsd: ctx.quotes.get(e.level) ?? null,
      });
      out.saleOps.add(hash);
      break;
    }
  }
}

/* ------------------------------------------------------------ Collections */

async function collectionEvent(db: Db, e: TzktEvent) {
  const contract = e.contract.address;
  if (e.tag === "create") {
    const p = e.payload as CreateEvent;
    if (p?.token_id == null || !p.creator) return; // another contract's event of the same name
    const rules = { creator: p.creator, royaltyBps: num(p.royalty_bps), maxSupply: num(p.max_supply) };
    // A token with nothing minted yet, such as one waiting for its drop, is not
    // in TzKT's token list, so it is added here and gets its metadata later.
    await db
      .insert(tokens)
      .values({ contract, tokenId: num(p.token_id)!, name: `#${p.token_id}`, media: "", ...rules })
      .onConflictDoUpdate({ target: [tokens.contract, tokens.tokenId], set: rules });
  } else if (e.tag === "freeze") {
    const p = e.payload as { token_id?: Nat };
    if (p?.token_id != null) await db.update(tokens).set({ frozen: true }).where(and(eq(tokens.contract, contract), eq(tokens.tokenId, num(p.token_id)!)));
  }
}

/* ------------------------------------------------------------------ Drops */

const PALETTE = ["#0E1B2C", "#FF6B3D", "#F4C98B", "#3FD9A0", "#9C8CFF", "#F3F0EA"];

async function dropsEvent(db: Db, e: TzktEvent, ctx: EventContext, out: EventResult) {
  const key = (id: Nat) => and(eq(drops.dropsContract, e.contract.address), eq(drops.dropId, num(id)!));
  switch (e.tag) {
    case "drop": {
      const p = e.payload as DropEvent;
      const [[c], [token]] = await Promise.all([
        db.select().from(collections).where(eq(collections.contract, p.fa2)),
        db.select().from(tokens).where(and(eq(tokens.contract, p.fa2), eq(tokens.tokenId, num(p.token_id)!))),
      ]);
      const terms = {
        contract: p.fa2,
        tokenId: num(p.token_id)!,
        serial: p.serial,
        priceMutez: num(p.price)!,
        supply: num(p.supply)!,
        perWallet: num(p.per_wallet)!,
        startsAt: new Date(p.start),
        endsAt: date(p.end),
        active: true,
        guard: p.guard ?? null,
      };
      await db
        .insert(drops)
        .values({
          slug: `drop-${p.drop_id}`,
          dropsContract: e.contract.address,
          dropId: num(p.drop_id)!,
          name: token?.name ?? c?.name ?? `Drop ${p.drop_id}`,
          creator: c?.creator ?? p.receiver,
          category: c?.category ?? "art",
          media: token?.media ?? "",
          blurb: token?.description?.slice(0, 300) ?? "",
          display: { style: c?.display.style ?? "photo", palette: c?.display.palette ?? PALETTE },
          ...terms,
        })
        .onConflictDoUpdate({ target: drops.slug, set: terms });
      break;
    }
    case "drop_active": {
      const p = e.payload as { drop_id: Nat; active: boolean };
      await db.update(drops).set({ active: p.active }).where(key(p.drop_id));
      break;
    }
    case "drop_mint": {
      const p = e.payload as DropMintEvent;
      await db.update(drops).set({ minted: sql`${drops.minted} + ${num(p.amount)}::int` }).where(key(p.drop_id));
      out.mintPrices.set(ctx.opHash(e), { priceMutez: num(p.price)!, xtzUsd: ctx.quotes.get(e.level) ?? null });
      break;
    }
  }
}

/* ------------------------------------------------- Verification registry */

async function registryEvent(db: Db, e: TzktEvent) {
  const updatedAt = new Date(e.timestamp);
  if (e.tag === "status") {
    const p = e.payload as StatusEvent;
    const set = { tier: num(p.tier)!, expiresAt: date(p.expiry), updatedAt };
    await db.insert(allowlist).values({ address: p.address, ...set }).onConflictDoUpdate({ target: allowlist.address, set });
  } else if (e.tag === "blocked") {
    const p = e.payload as { address: string; blocked: boolean };
    const set = { blocked: p.blocked, updatedAt };
    await db.insert(allowlist).values({ address: p.address, ...set }).onConflictDoUpdate({ target: allowlist.address, set });
  }
}

/* ------------------------------------------------------------------- Rent */

async function rentEvent(db: Db, e: TzktEvent, ctx: EventContext) {
  const rentContract = e.contract.address;
  const at = new Date(e.timestamp);
  const key = (id: Nat) => and(eq(rentDistributions.rentContract, rentContract), eq(rentDistributions.id, num(id)!));
  const setStatus = (id: Nat, status: "final" | "cancelled" | "closed") => db.update(rentDistributions).set({ status }).where(key(id));
  switch (e.tag) {
    case "rent_open": {
      const p = e.payload as RentOpenEvent;
      await db
        .insert(rentDistributions)
        .values({
          rentContract,
          id: num(p.id)!,
          contract: p.token,
          tokenId: num(p.token_id)!,
          period: p.period.slice(0, 100),
          snapshotLevel: num(p.snapshot_level)!,
          totalMutez: num(p.total)!,
          deadline: new Date(p.deadline),
          openedAt: at,
          xtzUsd: ctx.quotes.get(e.level) ?? null,
          opHash: ctx.opHash(e),
        })
        .onConflictDoNothing();
      break;
    }
    case "rent_share": {
      const p = e.payload as RentShareEvent;
      const share = and(eq(rentShares.rentContract, rentContract), eq(rentShares.distributionId, num(p.id)!), eq(rentShares.holder, p.holder));
      await db.delete(rentShares).where(share);
      if (num(p.amount)! > 0) await db.insert(rentShares).values({ rentContract, distributionId: num(p.id)!, holder: p.holder, amountMutez: num(p.amount)! });
      break;
    }
    case "rent_claim": {
      const p = e.payload as RentShareEvent;
      await db
        .update(rentShares)
        .set({ claimedAt: at })
        .where(and(eq(rentShares.rentContract, rentContract), eq(rentShares.distributionId, num(p.id)!), eq(rentShares.holder, p.holder)));
      break;
    }
    case "rent_final":
      await setStatus((e.payload as { id: Nat }).id, "final");
      break;
    case "rent_cancel":
      await setStatus((e.payload as { id: Nat }).id, "cancelled");
      break;
    case "rent_reclaim":
      await setStatus((e.payload as { id: Nat }).id, "closed");
      break;
  }
}
