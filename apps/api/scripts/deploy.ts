// Originates the Terrastra contracts and prints the settings to copy.
//
//   npm run deploy:check                     type-check the compiled contracts on a node; needs no key
//   npm run deploy -- [--property]           originate them, in order
//
// The signer comes from DEPLOY_SECRET_KEY (an unencrypted edsk/spsk/p2sk key).
// Give it on the command line or through a secret store; do not write it to a
// file in this repository. Use a throwaway key on a test network.
//
//   DEPLOY_SECRET_KEY   pays for the deployment and needs a few tez
//   DEPLOY_ADMIN        admin of every contract; defaults to a new multisig of DEPLOY_SIGNERS
//   DEPLOY_SIGNERS      comma-separated multisig signers; defaults to the deployer
//   DEPLOY_THRESHOLD    approvals needed (default: 2, or 1 with a single signer)
//   DEPLOY_TREASURY     receives the fees; defaults to the admin
//   TEZOS_NETWORK       shadownet (default) or mainnet
//   TEZOS_RPC           a node; defaults to a public one
//   SMARTPY_PYTHON      python with SmartPy installed (default: contracts/.venv/bin/python)

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { InMemorySigner } from "@taquito/signer";
import { TezosToolkit } from "@taquito/taquito";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const CONTRACTS = join(ROOT, "contracts");
const env = process.env;
const network = env.TEZOS_NETWORK === "mainnet" ? "mainnet" : "shadownet";
const rpc = env.TEZOS_RPC || (network === "mainnet" ? "https://rpc.tzkt.io/mainnet" : "https://rpc.shadownet.teztnets.com");
const venv = join(CONTRACTS, ".venv/bin/python");
const python = env.SMARTPY_PYTHON || (existsSync(venv) ? venv : "python3");
const PLACEHOLDER = "tz1burnburnburnburnburnburnburjAYjjX";
const fail = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};

function compile(name: string, args: Record<string, string>) {
  execFileSync(python, ["build.py", name, ...Object.entries(args).map(([k, v]) => `${k}=${v}`)], { cwd: CONTRACTS, stdio: ["ignore", "ignore", "pipe"] });
  const read = (file: string) => JSON.parse(readFileSync(join(CONTRACTS, "build", file), "utf8"));
  return { code: read(`${name}.json`), init: read(`${name}_storage.json`) };
}

async function check() {
  const all: Record<string, string> = { admin: PLACEHOLDER, treasury: PLACEHOLDER, registry: PLACEHOLDER, signers: PLACEHOLDER, threshold: "1" };
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${rpc}/chains/main/blocks/head/helpers/scripts/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as { gas?: string };
    if (!res.ok) throw new Error(JSON.stringify(data).slice(0, 600));
    return data;
  };
  let ok = true;
  for (const name of ["marketplace", "collection", "drops", "registry", "property_token", "rent", "multisig"]) {
    const { code, init } = compile(name, all);
    try {
      const { gas } = await post("typecheck_code", { program: code, gas: "1040000" });
      const storage = (code as { prim: string; args: unknown[] }[]).find((x) => x.prim === "storage")!;
      await post("typecheck_data", { data: init, type: storage.args[0], gas: "1040000" });
      console.log(`${name}: well typed, ${gas} gas units left`);
    } catch (err) {
      ok = false;
      console.error(`${name}: ${(err as Error).message}`);
    }
  }
  process.exit(ok ? 0 : 1);
}

async function deploy() {
  if (!env.DEPLOY_SECRET_KEY) fail("Set DEPLOY_SECRET_KEY. See the top of scripts/deploy.ts.");
  if (network === "mainnet" && !process.argv.includes("--mainnet-audited")) {
    fail("Refusing to deploy to mainnet. Add --mainnet-audited once the contracts have been audited.");
  }
  const property = process.argv.includes("--property");
  if (property && network === "mainnet" && !process.argv.includes("--legal-signoff")) {
    fail("Property units are securities. Add --legal-signoff once counsel has approved the issue.");
  }
  const tezos = new TezosToolkit(rpc);
  const signer = await InMemorySigner.fromSecretKey(env.DEPLOY_SECRET_KEY!);
  tezos.setProvider({ signer });
  const me = await signer.publicKeyHash();
  const balance = (await tezos.tz.getBalance(me)).toNumber() / 1e6;
  console.log(`Deploying to ${network} from ${me} (${balance} tez)`);

  const originate = async (name: string, args: Record<string, string>) => {
    const { code, init } = compile(name, args);
    const op = await tezos.contract.originate({ code, init });
    process.stdout.write(`${name}: ${op.contractAddress} (waiting for the block) `);
    await op.confirmation(2);
    console.log("confirmed");
    return op.contractAddress!;
  };

  const signers = (env.DEPLOY_SIGNERS || me).split(",").map((s) => s.trim());
  const threshold = env.DEPLOY_THRESHOLD || String(Math.min(2, signers.length));
  const admin = env.DEPLOY_ADMIN || (await originate("multisig", { signers: signers.join(","), threshold }));
  const treasury = env.DEPLOY_TREASURY || admin;
  const marketplace = await originate("marketplace", { admin, treasury });
  const studio = await originate("collection", { admin, open: "true", name: "Terrastra Studio" });
  const gameStudio = await originate("collection", { admin, open: "true", name: "Terrastra Game Studio" });
  const drops = await originate("drops", { admin, treasury });
  const registry = await originate("registry", { admin });
  const rent = await originate("rent", { admin });
  if (property) await originate("property_token", { admin, registry });

  console.log(`
Add to apps/api/.env:

TEZOS_NETWORK=${network}
INDEXER_MARKETPLACE=${marketplace}
STUDIO_CONTRACT=${studio}
GAME_STUDIO_CONTRACT=${gameStudio}
DROPS_CONTRACT=${drops}
REGISTRY_CONTRACT=${registry}
RENT_CONTRACT=${rent}

Next, let the two studio contracts trade, as a signer of ${admin}:

  npm run chain -w @terrastra/api -- allow-collection ${studio} per-token
  npm run chain -w @terrastra/api -- allow-collection ${gameStudio} per-token`);
}

await (process.argv.includes("--check") ? check() : deploy());
