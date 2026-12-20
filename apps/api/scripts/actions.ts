// What the admin of the contracts can do, as calls, and those calls as the
// lambdas that the multisig stores. No network access here.

import { ParameterSchema } from "@taquito/michelson-encoder";
import { encodeAddress } from "@taquito/utils";

export interface Node {
  prim?: string;
  args?: Micheline[];
  annots?: string[];
  string?: string;
  int?: string;
  bytes?: string;
}
export type Micheline = Node | Micheline[];

export type Role = "marketplace" | "registry" | "rent" | "drops" | "multisig";
export interface Call {
  on: Role;
  entrypoint: string;
  args: unknown;
}

const need = (ok: unknown, what: string) => {
  if (!ok) throw new Error(what);
};
export const isAddress = (s: string | undefined): s is string => /^(tz[1-4]|KT1)[1-9A-HJ-NP-Za-km-z]{33}$/.test(s ?? "");
const address = (s: string | undefined) => (need(isAddress(s), `not a Tezos address: ${s ?? "(nothing)"}`), s!);
const switched = (s: string | undefined) => (need(s === "on" || s === "off", "say on or off"), s === "on");
const whole = (s: string | undefined, max: number) => (need(/^\d+$/.test(s ?? "") && Number(s) <= max, `not a whole number up to ${max}: ${s ?? "(nothing)"}`), Number(s));

export const ACTIONS: Record<string, { usage: string; help: string; make(a: string[]): Call }> = {
  pause: { usage: "pause", help: "stop new listings, purchases and offers. Sellers and bidders can still take theirs back", make: () => ({ on: "marketplace", entrypoint: "set_paused", args: true }) },
  resume: { usage: "resume", help: "open the marketplace again", make: () => ({ on: "marketplace", entrypoint: "set_paused", args: false }) },
  "allow-collection": {
    usage: "allow-collection <KT1> per-token | allow-collection <KT1> <royalty receiver> <basis points>",
    help: "let a collection trade. per-token: each token names its royalty, as on the studio contracts",
    make: ([fa2, receiver, bps]) => {
      const perToken = receiver === "per-token";
      return { on: "marketplace", entrypoint: "set_collection", args: { active: true, fa2: address(fa2), per_token: perToken, royalty_bps: perToken ? 0 : whole(bps, 2_500), royalty_receiver: perToken ? address(fa2) : address(receiver) } };
    },
  },
  "stop-collection": {
    usage: "stop-collection <KT1>",
    help: "no new listings or purchases of a collection",
    make: ([fa2]) => ({ on: "marketplace", entrypoint: "set_collection", args: { active: false, fa2: address(fa2), per_token: false, royalty_bps: 0, royalty_receiver: address(fa2) } }),
  },
  fee: { usage: "fee <basis points>", help: "the marketplace fee. Change MARKET_FEE_BPS of the API too", make: ([bps]) => ({ on: "marketplace", entrypoint: "set_fee", args: whole(bps, 1_000) }) },
  "kyc-operator": { usage: "kyc-operator <tz1> on|off", help: "who may write approved investors to the registry", make: ([a, s]) => ({ on: "registry", entrypoint: "set_operator", args: { operator: address(a), active: switched(s) } }) },
  "block-investor": { usage: "block-investor <address> on|off", help: "stop an address from sending or receiving property units", make: ([a, s]) => ({ on: "registry", entrypoint: "set_blocked", args: { address: address(a), blocked: switched(s) } }) },
  "rent-operator": { usage: "rent-operator <tz1> on|off", help: "who may open and share out rent", make: ([a, s]) => ({ on: "rent", entrypoint: "set_operator", args: { operator: address(a), active: switched(s) } }) },
  drop: {
    usage: "drop <KT1> <token id> <supply> <price in tez> <limit per wallet> <start> <receiver> [end=<time>] [guard=<key>] [serial]",
    help: "a new drop. Times such as 2027-01-15T18:00Z; guard: the dropGuard of the API's /v1/config, against bots. The collection must make the drops contract a minter first",
    make: ([fa2, token, supply, price, limit, start, receiver, ...more]) => {
      const option = (name: string) => more.find((m) => m.startsWith(`${name}=`))?.slice(name.length + 1);
      const odd = more.find((m) => m !== "serial" && !/^(end|guard)=/.test(m));
      need(!odd, `not understood: ${odd}`);
      const [end, guard] = [option("end"), option("guard")];
      need(!guard || /^(edpk|sppk|p2pk|BLpk)\w{50,80}$/.test(guard), `not a public key: ${guard}`);
      need(/^\d+(\.\d{1,6})?$/.test(price ?? ""), `not a price in tez: ${price}`);
      const time = (s: string) => (need(/Z$/.test(s) && !Number.isNaN(Date.parse(s)), `not a time in UTC, ending in Z: ${s}`), new Date(s).toISOString());
      return {
        on: "drops",
        entrypoint: "configure_drop",
        args: {
          drop_id: null,
          config: {
            fa2: address(fa2), token_id: whole(token, 1e15), supply: whole(supply, 1e9), price: Math.round(Number(price) * 1e6), per_wallet: whole(limit, 1e6),
            start: time(start ?? ""), end: end ? time(end) : null, receiver: address(receiver), serial: more.includes("serial"), guard: guard ?? null,
          },
        },
      };
    },
  },
  "drop-active": { usage: "drop-active <drop id> on|off", help: "stop or reopen a drop", make: ([id, s]) => ({ on: "drops", entrypoint: "set_active", args: { drop_id: whole(id, 1e15), active: switched(s) } }) },
  signers: {
    usage: "signers <address,address,...> <approvals needed>",
    help: "replace the multisig's signers. Every open proposal becomes void",
    make: ([list, n]) => {
      const signers = (list ?? "").split(",").map(address);
      const threshold = whole(n, signers.length);
      need(threshold > 0, "at least one approval is needed");
      return { on: "multisig", entrypoint: "configure", args: { signers, threshold } };
    },
  },
};

const isNode = (m: Micheline | undefined): m is Node => !!m && !Array.isArray(m);

/** The type of an entrypoint, from a contract's code. */
export function entrypointType(code: Micheline[], name: string): Node {
  const find = (n: Micheline | undefined): Node | undefined => {
    if (!isNode(n)) return undefined;
    if (n.annots?.includes(`%${name}`)) return n;
    return n.prim === "or" ? (find(n.args![0]) ?? find(n.args![1])) : undefined;
  };
  const type = find((code.find((s) => isNode(s) && s.prim === "parameter") as Node | undefined)?.args?.[0]);
  if (!type) throw new Error(`the contract has no entrypoint ${name}`);
  return type;
}

/** Types inside PUSH and CONTRACT carry no field names. */
const bare = (t: Micheline): Micheline => (isNode(t) ? { prim: t.prim, ...(t.args ? { args: t.args.map(bare) } : {}) } : t.map(bare));

export const encode = (type: Node, args: unknown) => new ParameterSchema(type as never).EncodeObject(args as never) as Micheline;

/** Arguments with their names and readable addresses. */
export const decode = (type: Node, value: Micheline) =>
  JSON.stringify(new ParameterSchema(type as never).Execute(value), (_k, x: unknown) => (x && typeof x === "object" && "toNumber" in x ? Number(x) : x));

/** A lambda that calls one entrypoint: what the multisig keeps until enough signers approve it. */
export function lambdaOf(to: string, entrypoint: string, type: Node, value: Micheline): Micheline[] {
  const t = bare(type);
  return [
    { prim: "UNPAIR" },
    { prim: "SWAP" },
    { prim: "PUSH", args: [{ prim: "address" }, { string: `${to}%${entrypoint}` }] },
    { prim: "CONTRACT", args: [t] },
    { prim: "IF_NONE", args: [[{ prim: "PUSH", args: [{ prim: "string" }, { string: "NO_CONTRACT" }] }, { prim: "FAILWITH" }], []] },
    { prim: "PUSH", args: [{ prim: "mutez" }, { int: "0" }] },
    { prim: "PUSH", args: [t, value] },
    { prim: "TRANSFER_TOKENS" },
    { prim: "CONS" },
    { prim: "SWAP" },
    { prim: "PAIR" },
  ];
}

/**
 * What a stored lambda does, or null if it is anything but one plain call. It
 * is built again from the parts and compared, so nothing can hide in it.
 */
export function readLambda(lambda: Micheline): { to: string; entrypoint: string; value: Micheline } | null {
  if (!Array.isArray(lambda) || lambda.length !== 11) return null;
  const target = isNode(lambda[2]) ? lambda[2].args?.[1] : undefined;
  const push = isNode(lambda[6]) ? lambda[6].args : undefined;
  if (!isNode(target) || !push || !isNode(push[0])) return null;
  // Nodes give back an address as 22 bytes, followed by the entrypoint's name.
  const [to, entrypoint] = target.bytes ? [encodeAddress(target.bytes.slice(0, 44)), Buffer.from(target.bytes.slice(44), "hex").toString()] : (target.string ?? "").split("%");
  if (!entrypoint || !isAddress(to)) return null;
  lambda = lambda.with(2, { prim: "PUSH", args: [{ prim: "address" }, { string: `${to}%${entrypoint}` }] });
  return canonical(lambdaOf(to, entrypoint, push[0], push[1])) === canonical(lambda) ? { to, entrypoint, value: push[1] } : null;
}

const canonical = (m: Micheline): string =>
  Array.isArray(m) ? `[${m.map(canonical).join()}]` : m.prim ? `${m.prim}(${(m.args ?? []).map(canonical).join()})${(m.annots ?? []).join(" ")}` : JSON.stringify([m.string, m.int, m.bytes]);
