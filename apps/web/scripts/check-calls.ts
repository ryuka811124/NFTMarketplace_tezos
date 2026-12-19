// Runs every call in lib/calls.ts against the compiled contracts on a Tezos
// node (a simulation; nothing is sent). Each must reach the contract's own
// logic: it either succeeds or stops with the failure code expected here.
//
//   npm run check:calls -w @terrastra/web        (compile first: contracts/build.py all)

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MichelsonMap, ParameterSchema } from "@taquito/michelson-encoder";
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

async function main() {
  const chainId = (await (await fetch(`${RPC}/chains/main/chain_id`)).json()) as string;
  let failed = 0;
  for (const [name, call, expected] of CASES) {
    const { code, storage } = load(name);
    // The studio build must let anyone create.
    const open = name === "collection" ? (JSON.parse(JSON.stringify(storage).replace('{"prim":"False"}', '{"prim":"True"}')) as Node) : storage;
    const type = find(code.find((n) => n.prim === "parameter")!, `%${call.entrypoint}`);
    if (!type) throw new Error(`${name} has no ${call.entrypoint}`);
    const input = new ParameterSchema(type).EncodeObject(toArgs(call.args, MichelsonMap as never) as never);
    const res = await fetch(`${RPC}/chains/main/blocks/head/helpers/scripts/run_code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ script: code, storage: open, input, entrypoint: call.entrypoint, amount: String(call.mutez ?? 0), balance: "100000000", chain_id: chainId, source: ME, payer: ME }),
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
