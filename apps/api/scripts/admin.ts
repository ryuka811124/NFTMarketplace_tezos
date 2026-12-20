// The admin's calls to the deployed contracts. When the admin is the multisig,
// a call is proposed, approved by other signers, then executed.
//
//   npm run chain -w @terrastra/api                            all commands
//   npm run chain -w @terrastra/api -- status                  what is set, and the open proposals; needs no key
//   npm run chain -w @terrastra/api -- pause                   propose it (or do it, when one approval is enough)
//   npm run chain -w @terrastra/api -- approve 4
//   npm run chain -w @terrastra/api -- execute 4
//   npm run chain -w @terrastra/api -- check                   simulate every command on a test node; needs no key
//
// The contracts come from apps/api/.env. The signer's key comes from
// ADMIN_SECRET_KEY on the command line or from a secret store: never write it
// to a file. Add --yes to skip the question before sending.

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { InMemorySigner } from "@taquito/signer";
import { TezosToolkit } from "@taquito/taquito";
import { loadConfig } from "../src/config";
import { ACTIONS, decode, encode, entrypointType, lambdaOf, readLambda, type Call, type Micheline, type Node, type Role } from "./actions";

const args = process.argv.slice(2).filter((a) => a !== "--yes");
const [command, ...rest] = args;
const config = loadConfig();
const tezos = new TezosToolkit(config.TEZOS_RPC_URLS[0]);
const contracts: Record<Exclude<Role, "multisig">, string | undefined> = {
  marketplace: config.INDEXER_MARKETPLACE,
  registry: config.REGISTRY_CONTRACT,
  rent: config.RENT_CONTRACT,
  drops: config.DROPS_CONTRACT,
};

interface MultisigStorage {
  signers: string[];
  threshold: { toNumber(): number };
  next_id: { toNumber(): number };
  valid_from: { toNumber(): number };
  proposals: { get(id: number): Promise<{ action: Micheline; note: string; approvals: string[]; expiry: string } | undefined> };
}

const codeOf = async (address: string) => (await tezos.rpc.getScript(address)).code as Micheline[];
const storageOf = async <T>(address: string) => (await (await tezos.contract.at(address)).storage()) as T;
const short = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === "object" && "toNumber" in x ? String(x) : x));

const market = () => {
  if (!contracts.marketplace) throw new Error("INDEXER_MARKETPLACE is not set in apps/api/.env");
  return contracts.marketplace;
};
const adminOf = async (contract: string) => (await storageOf<{ admin: string }>(contract)).admin;

async function describe(action: Micheline) {
  const c = readLambda(action);
  if (!c) return "NOT A PLAIN CALL. Do not approve it unless you know exactly what it does:\n     " + JSON.stringify(action);
  const name = Object.entries(contracts).find(([, a]) => a === c.to)?.[0];
  // The names come from the contract that would be called.
  const args = await codeOf(c.to).then((code) => decode(entrypointType(code, c.entrypoint), c.value)).catch(() => JSON.stringify(c.value));
  return `${c.entrypoint} on ${name ? `the ${name} (${c.to})` : `${c.to}, WHICH IS NOT ONE OF THE CONTRACTS IN .env`}: ${args}`;
}

async function proposal(multisig: string, id: number) {
  const s = await storageOf<MultisigStorage>(multisig);
  const p = id >= s.valid_from.toNumber() ? await s.proposals.get(id) : undefined;
  if (!p) throw new Error(`there is no open proposal ${id}`);
  return { ...p, threshold: s.threshold.toNumber() };
}
const show = async (id: number, p: Awaited<ReturnType<typeof proposal>>) =>
  console.log(`  ${id}  "${p.note}": ${p.approvals.length} of ${p.threshold} approvals (${p.approvals.join(", ")}), until ${p.expiry}\n     ${await describe(p.action)}`);

async function status() {
  const s = await storageOf<{ admin: string; paused: boolean; fee_bps: unknown; treasury: string }>(market());
  console.log(`marketplace ${market()}: ${s.paused ? "PAUSED" : "open"}, fee ${s.fee_bps} basis points to ${s.treasury}`);
  for (const [name, a] of Object.entries(contracts)) if (a) console.log(`admin of the ${name}: ${await adminOf(a)}`);
  if (!s.admin.startsWith("KT1")) return;
  const m = await storageOf<MultisigStorage>(s.admin);
  console.log(`signers: ${m.signers.join(", ")}; ${m.threshold} approvals needed`);
  const end = m.next_id.toNumber();
  let open = 0;
  for (let id = Math.max(m.valid_from.toNumber(), end - 50); id < end; id++) {
    const p = await proposal(s.admin, id).catch(() => null);
    if (!p || Date.parse(p.expiry) < Date.now()) continue;
    if (!open++) console.log("open proposals:");
    await show(id, p);
  }
  if (!open) console.log("no open proposals");
}

async function send(to: string, entrypoint: string, value: Micheline, what: string) {
  const key = process.env.ADMIN_SECRET_KEY;
  if (!key) throw new Error("Set ADMIN_SECRET_KEY. See the top of scripts/admin.ts.");
  const signer = await InMemorySigner.fromSecretKey(key);
  tezos.setProvider({ signer });
  console.log(`${config.TEZOS_NETWORK}, as ${await signer.publicKeyHash()}: ${what}`);
  if (!process.argv.includes("--yes")) {
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await ask.question("Send it? Type yes: ");
    ask.close();
    if (answer.trim() !== "yes") return console.log("Nothing was sent."), false;
  }
  const op = await tezos.contract.transfer({ to, amount: 0, parameter: { entrypoint, value: value as never } });
  process.stdout.write(`${op.hash} (waiting for the block) `);
  await op.confirmation(2);
  console.log("confirmed");
  return true;
}

const callTarget = async (call: Call) => {
  if (call.on === "multisig") return adminOf(market());
  const to = contracts[call.on];
  if (!to) throw new Error(`the ${call.on} contract is not set in apps/api/.env`);
  return to;
};

async function act(name: string) {
  const call = ACTIONS[name].make(rest);
  const to = await callTarget(call);
  const type = entrypointType(await codeOf(to), call.entrypoint);
  const value = encode(type, call.args);
  const admin = call.on === "multisig" ? to : await adminOf(to);
  const what = `${args.join(" ")}\n  ${call.entrypoint} ${short(call.args)} on ${to}`;
  if (!admin.startsWith("KT1")) return void (await send(to, call.entrypoint, value, what));

  const m = await storageOf<MultisigStorage>(admin);
  const id = m.next_id.toNumber();
  const pair: Node = { prim: "Pair", args: [lambdaOf(to, call.entrypoint, type, value), { string: args.join(" ").slice(0, 200) }] };
  if (!(await send(admin, "propose", pair, `propose: ${what}`))) return;
  const needed = m.threshold.toNumber();
  if (needed <= 1) return void (await send(admin, "execute", { int: String(id) }, `execute proposal ${id}`));
  console.log(`This should be proposal ${id} (check with: status). ${needed - 1} more approval${needed > 2 ? "s" : ""} within 14 days: approve ${id}, then execute ${id}.`);
}

async function decide(entrypoint: "approve" | "execute") {
  const id = Number(rest[0]);
  if (!Number.isInteger(id)) throw new Error(`which proposal? ${entrypoint} <number>`);
  const multisig = await adminOf(market());
  const p = await proposal(multisig, id);
  await show(id, p);
  if (entrypoint === "execute" && p.approvals.length < p.threshold) throw new Error("it does not have enough approvals yet");
  const value: Node = entrypoint === "approve" ? { prim: "Pair", args: [{ prim: "True" }, { int: String(id) }] } : { int: String(id) };
  await send(multisig, entrypoint, value, `${entrypoint} proposal ${id}`);
}

/** Put every command through the compiled multisig on a node, and look at the call that comes out. */
async function check() {
  const rpc = config.TEZOS_RPC_URLS[0];
  const ME = "tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb";
  const KT = "KT1PWx2mnDueood7fEmfbBDKx1D9BAnnXitn";
  const SELF = "KT1TezoooozzSmartPyzzSTATiCzzzwwBFA1";
  const build = new URL("../../../contracts/build/", import.meta.url);
  const load = (file: string) => JSON.parse(readFileSync(new URL(file, build), "utf8"));
  const multisig = load("multisig.json") as Micheline[];
  const chainId = await tezos.rpc.getChainId();
  const cases = [
    ["pause"], ["resume"], ["allow-collection", KT, "per-token"], ["allow-collection", KT, ME, "750"], ["stop-collection", KT], ["fee", "150"],
    ["kyc-operator", ME, "on"], ["block-investor", ME, "off"], ["rent-operator", ME, "off"], ["drop", KT, "1", "100", "2.5", "3", "2027-01-15T18:00Z", ME],
    ["drop", KT, "1", "100", "0", "3", "2027-01-15T18:00Z", ME, "end=2027-02-15T18:00Z", "guard=edpkvGfYw3LyB1UcCahKQk4rF2tvbMUk8GFiTuMjL75uGXrpvKXhjn", "serial"], ["drop-active", "4", "off"], ["signers", `${ME},${KT}`, "2"],
  ];
  const missing = Object.keys(ACTIONS).filter((a) => !cases.some((c) => c[0] === a));
  if (missing.length) throw new Error(`no check for ${missing}`);
  const soon = new Date(Date.now() + 86_400_000).toISOString();
  const run = async (entrypoint: string, input: Micheline, proposals: Micheline[], others: unknown[]) => {
    // In the order of the compiled storage: metadata, next_id, proposals, signers, threshold, valid_from.
    const storage = { prim: "Pair", args: [[], { int: "2" }, proposals, [{ string: ME }], { int: "1" }, { int: "1" }] };
    const res = await fetch(`${rpc}/chains/main/blocks/head/helpers/scripts/run_code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ script: multisig, storage, input, entrypoint, amount: "0", balance: "0", chain_id: chainId, source: ME, payer: ME, self: SELF, other_contracts: others }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(text.replace(/\s+/g, " ").slice(0, 400));
    return JSON.parse(text) as { lazy_storage_diff: { diff: { updates: { value: { args: Micheline[] } }[] } }[]; operations: { kind: string; destination?: string; parameters?: { entrypoint: string; value: unknown } }[] };
  };
  let failed = 0;
  for (const c of cases) {
    try {
      const call = ACTIONS[c[0]].make(c.slice(1));
      const code = load(`${call.on}.json`) as Micheline[];
      const type = entrypointType(code, call.entrypoint);
      const value = encode(type, call.args);
      const lambda = lambdaOf(KT, call.entrypoint, type, value);
      const diff = (await run("propose", { prim: "Pair", args: [lambda, { string: "check" }] }, [], [])).lazy_storage_diff;
      const kept = diff.flatMap((d) => d.diff.updates).map((u) => (Array.isArray(u.value) ? (u.value as Micheline[])[0] : u.value.args[0]));
      // What another signer will be shown, from the form in which the node keeps it.
      const read = kept.map(readLambda).find(Boolean);
      if (read?.to !== KT || read.entrypoint !== call.entrypoint) throw new Error("the stored proposal does not read back");
      const shown = decode(type, read.value);
      const stored = [{ prim: "Elt", args: [{ int: "1" }, { prim: "Pair", args: [lambda, [{ string: ME }], { string: soon }, { string: "check" }] }] }];
      const others = [{ address: KT, type: (code.find((s) => !Array.isArray(s) && s.prim === "parameter") as Node).args![0] }];
      const op = (await run("execute", { int: "1" }, stored, others)).operations.find((o) => o.kind === "transaction");
      if (op?.destination !== KT || op.parameters?.entrypoint !== call.entrypoint) throw new Error(`unexpected result: ${JSON.stringify(op)}`);
      console.log(`ok   ${c.join(" ")} -> ${call.on}.${op.parameters.entrypoint} ${shown}`);
    } catch (err) {
      failed++;
      console.log(`FAIL ${c.join(" ")}: ${(err as Error).message}`);
    }
  }
  if (failed) process.exit(1);
}

try {
  if (command === "status") await status();
  else if (command === "check") await check();
  else if (command === "approve" || command === "execute") await decide(command);
  else if (command && Object.hasOwn(ACTIONS, command)) await act(command);
  else {
    console.log("npm run chain -w @terrastra/api -- <command>\n\n  status\n  approve <proposal>\n  execute <proposal>\n  check");
    for (const a of Object.values(ACTIONS)) console.log(`  ${a.usage}\n      ${a.help}`);
    if (command) process.exit(1);
  }
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
