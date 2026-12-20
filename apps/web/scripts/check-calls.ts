// Runs every call in lib/calls.ts against the compiled contracts on a Tezos
// node (a simulation; nothing is sent). Each must reach the contract's own
// logic: it either succeeds or stops with the failure code expected here.
//
//   npm run check:calls -w @terrastra/web        (compile first: contracts/build.py all)

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MichelsonMap, ParameterSchema } from "@taquito/michelson-encoder";
import { InMemorySigner } from "@taquito/signer";
import { permitBytes } from "../../api/src/permits";
import { TEST_KEY } from "../e2e/fixture";
import * as calls from "../lib/calls";
import { toArgs } from "../lib/tx-args";

const BUILD = join(dirname(fileURLToPath(import.meta.url)), "../../../contracts/build");
const RPC = process.env.TEZOS_RPC || "https://rpc.shadownet.teztnets.com";
const ME = "tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb"; // a well-known test address
const KT = "KT1TezoooozzSmartPyzzSTATiCzzzwwBFA1";

type Node = { prim: string; args?: Node[]; annots?: string[] };
const load = (name: string) => ({
  code: JSON.parse(readFileSync(join(BUILD, `${name}.json`), "utf8")) as Node[],
  storage: JSON.parse(readFileSync(join(BUILD, `${name}_storage.json`), "utf8")) as Node,
});
const find = (n: Node, annot: string): Node | undefined => (n.annots?.includes(annot) ? n : n.args?.map((a) => find(a, annot)).find(Boolean));

const soon = new Date(Date.now() + 86_400_000);
const CASES: [contract: string, call: calls.Call, expected: string | null][] = [
  ["marketplace", calls.buy(KT, [{ listingId: 1, amount: 2, price: 1.5 }]), "NO_LISTING"],
  ["collection", calls.list(KT, { fa2: KT, tokenId: 0, owner: ME, price: 1, amount: 1, expiry: soon })[0], null],
  ["marketplace", calls.list(KT, { fa2: KT, tokenId: 0, owner: ME, price: 1, amount: 1, expiry: soon })[1], "UNKNOWN_COLLECTION"],
  ["marketplace", calls.cancelListing(KT, 3), "NO_LISTING"],
  ["marketplace", calls.offer(KT, { fa2: KT, price: 2, expiry: null, tokenId: 4 }), "UNKNOWN_COLLECTION"],
  ["marketplace", calls.offer(KT, { fa2: KT, price: 2, expiry: soon, tokenIds: [9, 3, 3], criteria: "Material: Jade" }), "UNKNOWN_COLLECTION"],
  ["marketplace", calls.offer(KT, { fa2: KT, price: 2, expiry: null }), "UNKNOWN_COLLECTION"],
  ["marketplace", calls.cancelOffer(KT, 3), "NO_OFFER"],
  ["marketplace", calls.acceptOffer(KT, { offerId: 1, fa2: KT, tokenId: 2, owner: ME })[1], "NO_OFFER"],
  ["property_token", calls.acceptOffer(KT, { offerId: 1, fa2: KT, tokenId: 2, owner: ME })[2], null],
  ["drops", calls.mintDrop(KT, { dropId: 1, amount: 2, price: 3 }), "NO_DROP"],
  ["collection", calls.createToken(KT, { creator: ME, metadataUri: "ipfs://bafy", supply: 10, mintNow: 2, royaltyBps: 750 }), null],
  ["collection", calls.setMinter(KT, KT, true), null],
  ["collection", calls.transfer(KT, { from: ME, to: ME, tokenId: 0, amount: 1 }), "FA2_TOKEN_UNDEFINED"],
  ["rent", calls.claimRent(KT, ME, [1, 2]), "NO_DISTRIBUTION"],
  ["rent", calls.openRent(KT, { fa2: KT, tokenId: 0, period: "Q4 2026", level: 1, deadline: new Date(Date.now() + 400 * 86_400_000), mutez: 5_000_000 }), "NOT_OPERATOR"],
  ["rent", calls.allocateRent(KT, 1, [{ holder: ME, mutez: 5 }]), "NOT_OPERATOR"],
  ["rent", calls.finalizeRent(KT, 1), "NOT_OPERATOR"],
  ["rent", calls.cancelRent(KT, 1), "NOT_OPERATOR"],
  ["registry", calls.setInvestors(KT, [{ address: ME, tier: 1, expiry: soon.toISOString() }, { address: ME, tier: 0, expiry: null }]), "NOT_OPERATOR"],
];

/** The storage of the drops contract with one guarded drop in it. */
function guardedDrop(storage: Node, guard: string): Node {
  const value = (o: object) => o as Node;
  const config = [
    value({ prim: "None" }), value({ string: KT }), { prim: "Some", args: [value({ string: guard })] }, value({ int: "5" }), value({ int: "3000000" }),
    value({ string: ME }), { prim: "False" }, value({ string: "2026-01-01T00:00:00Z" }), value({ int: "10" }), value({ int: "0" }),
  ];
  const pair = (list: Node[]): Node => (list.length === 1 ? list[0] : { prim: "Pair", args: [list[0], pair(list.slice(1))] });
  const copy = structuredClone(storage);
  // admin, bought, drops, ...
  copy.args![1].args![1].args![0] = [{ prim: "Elt", args: [value({ int: "1" }), pair([{ prim: "True" }, pair(config), value({ int: "0" })])] }] as never;
  return copy;
}

async function main() {
  const chainId = (await (await fetch(`${RPC}/chains/main/chain_id`)).json()) as string;
  // Permits as the API signs them: the compiled contract has to rebuild the same bytes.
  const guard = new InMemorySigner(TEST_KEY);
  const permit = async (change: Partial<Parameters<typeof permitBytes>[0]> = {}) => {
    const expiry = new Date(Math.floor(soon.getTime() / 1000) * 1000);
    return { expiry: expiry.toISOString(), signature: (await guard.sign(permitBytes({ contract: KT, chainId, dropId: 1, buyer: ME, expiry, ...change }))).prefixSig };
  };
  const mint = (p: calls.Permit | null) => calls.mintDrop(KT, { dropId: 1, amount: 2, price: 3, permit: p });
  // NOT_MINTABLE comes after the permit: there is no token contract here.
  CASES.push(["drops", mint(await permit()), "NOT_MINTABLE"], ["drops", mint(null), "PERMIT_NEEDED"], ["drops", mint(await permit({ buyer: KT })), "BAD_PERMIT"], ["drops", mint(await permit({ dropId: 2 })), "BAD_PERMIT"]);
  const guardKey = await guard.publicKey();
  let failed = 0;
  for (const [name, call, expected] of CASES) {
    const { code, storage } = load(name);
    // The studio build must let anyone create.
    const open = name === "collection" ? (JSON.parse(JSON.stringify(storage).replace('{"prim":"False"}', '{"prim":"True"}')) as Node) : name === "drops" && expected !== "NO_DROP" ? guardedDrop(storage, guardKey) : storage;
    const type = find(code.find((n) => n.prim === "parameter")!, `%${call.entrypoint}`);
    if (!type) throw new Error(`${name} has no ${call.entrypoint}`);
    const input = new ParameterSchema(type).EncodeObject(toArgs(call.args, MichelsonMap as never) as never);
    const res = await fetch(`${RPC}/chains/main/blocks/head/helpers/scripts/run_code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ script: code, storage: open, input, entrypoint: call.entrypoint, amount: String(call.mutez ?? 0), balance: "100000000", chain_id: chainId, source: ME, payer: ME, self: KT }),
    });
    const text = await res.text();
    const got = res.ok ? null : (/"with":\{"string":"([^"]+)"/.exec(text.replace(/\s/g, ""))?.[1] ?? text.slice(0, 300));
    const ok = got === expected;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}.${call.entrypoint}: ${got ?? "succeeds"}${ok ? "" : ` (expected ${expected ?? "success"})`}`);
  }
  process.exit(failed ? 1 : 0);
}

void main();
