// Permits for guarded drops. The drops contract takes a mint only with a
// permit signed by the drop's guard key, and this server signs one only for a
// wallet that passes the checks here. That makes a bot with a thousand wallets
// expensive; it cannot make it impossible.

import { createHash, randomBytes } from "node:crypto";
import { packDataBytes } from "@taquito/michel-codec";
import { InMemorySigner } from "@taquito/signer";
import { and, eq, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Config } from "./config";
import type { Db } from "./db/client";
import { dropPermits, drops, wallets } from "./db/schema";
import { isBlocked } from "./moderation";
import type { Secrets } from "./secret";

/** Every puzzle is this many zero bits at the start of a hash. Several small ones take a steadier time than one large one. */
export const PUZZLE = { count: 16, bits: 13 };
const PUZZLE_MS = 10 * 60_000;
/** Long enough to read the price and confirm in the wallet. */
const PERMIT_MS = 30 * 60_000;
/** Wallets per drop from one network address: a family or an office, not a farm. */
const PER_ADDRESS = 5;

export class Refused extends Error {
  statusCode = 403;
}

export interface Permit {
  expiry: string;
  signature: string;
}

const chains = { mainnet: "NetXdQprcVkpaWU", shadownet: "NetXsqzbfFenSTS" };

/** The bytes that the contract rebuilds and checks (dtypes.permitted in contracts/drops.py). */
export function permitBytes(p: { contract: string; chainId: string; dropId: number; buyer: string; expiry: Date }): string {
  const types = ["address", "chain_id", "nat", "address", "timestamp"].map((prim) => ({ prim }));
  const values = [{ string: p.contract }, { string: p.chainId }, { int: String(p.dropId) }, { string: p.buyer }, { int: String(p.expiry.getTime() / 1000) }];
  const comb = <T extends object>(prim: string, list: T[]): object => (list.length === 1 ? list[0] : { prim, args: [list[0], comb(prim, list.slice(1))] });
  return packDataBytes(comb("Pair", values) as never, comb("pair", types) as never).bytes;
}

/** A question whose answer takes a browser a few seconds, for one wallet and one drop. Nothing is stored. */
export function newPuzzle(secrets: Secrets, drop: string, buyer: string, now = Date.now()) {
  const body = [randomBytes(12).toString("base64url"), now + PUZZLE_MS].join(".");
  return { puzzle: `${body}.${secrets.sign("permits", `${body}.${drop}.${buyer}`)}`, ...PUZZLE };
}

const zeros = (hash: Buffer, bits: number) => hash.readUInt32BE(0) >>> (32 - bits) === 0;

export function solved(secrets: Secrets, drop: string, buyer: string, puzzle: string, answers: number[], now = Date.now()): boolean {
  const [salt, until, signature] = puzzle.split(".");
  if (!signature || !secrets.verify("permits", `${salt}.${until}.${drop}.${buyer}`, signature) || Number(until) < now) return false;
  return answers.length === PUZZLE.count && answers.every((a, i) => zeros(createHash("sha256").update(`${puzzle}:${i}:${a}`).digest(), PUZZLE.bits));
}

export interface Guard {
  /** Name it as the guard of a drop. */
  publicKey: string;
  sign(drop: { contract: string; dropId: number }, buyer: string, now?: Date): Promise<Permit>;
}

export async function openGuard(config: Config): Promise<Guard | null> {
  if (!config.DROP_GUARD_KEY) return null;
  const signer = await InMemorySigner.fromSecretKey(config.DROP_GUARD_KEY);
  return {
    publicKey: await signer.publicKey(),
    async sign({ contract, dropId }, buyer, now = new Date()) {
      const expiry = new Date(Math.floor((now.getTime() + PERMIT_MS) / 1000) * 1000);
      const bytes = permitBytes({ contract, chainId: chains[config.TEZOS_NETWORK], dropId, buyer, expiry });
      return { expiry: expiry.toISOString(), signature: (await signer.sign(bytes)).prefixSig };
    },
  };
}

/** Count this wallet against the drop, or refuse it. */
async function admit(db: Db, secrets: Secrets, drop: string, buyer: string, ip: string) {
  if (await isBlocked(db, buyer)) throw new Refused("This address may not use Terrastra.");
  // The network address itself is not kept, only a keyed hash, for as long as the drop's permits are.
  const source = secrets.sign("permits", `${drop}.${ip}`);
  const mine = and(eq(dropPermits.drop, drop), eq(dropPermits.address, buyer));
  await db.transaction(async (tx) => {
    // One at a time for each drop, or two requests could both take the last place.
    await tx.execute(sql`SELECT slug FROM drops WHERE slug = ${drop} FOR UPDATE`);
    if ((await tx.select({ x: dropPermits.drop }).from(dropPermits).where(mine)).length) return;
    const [me, them] = [alias(wallets, "me"), alias(wallets, "them")];
    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(dropPermits)
      .leftJoin(me, eq(me.address, buyer))
      .leftJoin(them, eq(them.address, dropPermits.address))
      .where(
        and(
          eq(dropPermits.drop, drop),
          ne(dropPermits.address, buyer),
          // The same place, or first paid by the same wallet, which is how farms are filled.
          or(eq(dropPermits.source, source), and(eq(me.funderShared, false), eq(me.funder, them.funder))),
        ),
      );
    if (n >= PER_ADDRESS) throw new Refused("Too many wallets took part in this drop from here. Try again from another network.");
    await tx.insert(dropPermits).values({ drop, address: buyer, source }).onConflictDoNothing();
  });
}

/** A permit for a wallet that answered the puzzle. Asking again gives a new one, not a second place. */
export async function givePermit(db: Db, guard: Guard, secrets: Secrets, p: { drop: string; buyer: string; ip: string; puzzle: string; answers: number[] }): Promise<Permit> {
  const [d] = await db.select().from(drops).where(eq(drops.slug, p.drop));
  if (!d?.guard || !d.dropsContract || d.dropId == null) throw Object.assign(new Error("This drop needs no permit."), { statusCode: 404 });
  if (d.guard !== guard.publicKey) throw Object.assign(new Error("This drop is guarded by somebody else."), { statusCode: 409 });
  if (!solved(secrets, p.drop, p.buyer, p.puzzle, p.answers)) throw new Refused("The check was not passed. Try again.");
  await admit(db, secrets, p.drop, p.buyer, p.ip);
  return guard.sign({ contract: d.dropsContract, dropId: d.dropId }, p.buyer);
}

/** Who asked, and from where, is of no use once a drop is over. */
export const dropOldPermits = (db: Db) => db.delete(dropPermits).where(sql`${dropPermits.createdAt} < now() - interval '30 days'`);
