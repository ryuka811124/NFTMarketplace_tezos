// A stand-in Tezos node for the end-to-end tests. It serves the compiled
// contracts at the test addresses, and puts each operation in the next block.
// It also stands in for an IPFS node.

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { b58Encode, PrefixV2 } from "@taquito/utils";
import { cidOf } from "../../api/src/media/cid";
import { CONTRACTS, HOLDERS } from "./fixture";

const BUILD = join(__dirname, "../../../contracts/build");
const FILE: Record<string, string> = {
  [CONTRACTS.market]: "marketplace",
  [CONTRACTS.studio]: "collection",
  [CONTRACTS.game]: "collection",
  [CONTRACTS.art]: "collection",
  [CONTRACTS.drops]: "drops",
  [CONTRACTS.rent]: "rent",
  [CONTRACTS.registry]: "registry",
};

type Node = { prim: string; args?: Node[]; annots?: string[] };
const load = (name: string) => JSON.parse(readFileSync(join(BUILD, `${name}.json`), "utf8"));

function entrypoints(code: Node[]) {
  const out: Record<string, Node> = {};
  const walk = (n: Node) => {
    const name = n.annots?.find((a) => a.startsWith("%"))?.slice(1);
    if (name) out[name] = n;
    if (n.prim === "or") n.args!.forEach(walk);
  };
  walk(code.find((x) => x.prim === "parameter")!.args![0]);
  return out;
}

const bytes = (n: number, size: number) => {
  const b = new Uint8Array(size);
  new DataView(b.buffer).setUint32(0, n);
  return b;
};
const blockHash = (n: number) => b58Encode(bytes(n, 32), PrefixV2.BlockHash);
const opHash = (n: number) => b58Encode(bytes(n, 32), PrefixV2.OperationHash);

export function startRpc(port: number) {
  let level = 1000;
  const ops = new Map<number, string>(); // level -> operation in that block
  const header = (n: number) => ({ level: n, hash: blockHash(n), predecessor: blockHash(n - 1), timestamp: new Date().toISOString(), proto: 1, chain_id: "NetXsqzbfFenSTS" });

  const answer = (method: string, path: string): unknown => {
    // As TzKT would answer: who held the property at a block.
    if (path.startsWith("/tzkt/v1/tokens/historical_balances/")) return HOLDERS.map(([address, balance]) => ({ account: { address }, balance }));
    if (path === "/e2e/send") {
      ops.set(++level, opHash(level));
      return opHash(level);
    }
    const contract = path.match(/\/contracts\/(\w+)(?:\/(\w+))?/);
    if (contract) {
      const [, address, what] = contract;
      if (what === "balance") return "1000000000";
      const file = FILE[address];
      if (!file) return undefined;
      const script = { code: load(file), storage: load(`${file}_storage`) };
      if (!what) return { balance: "0", script };
      if (what === "script") return script;
      if (what === "entrypoints") return { entrypoints: entrypoints(load(file)) };
      return undefined;
    }
    const block = path.match(/\/blocks\/([^/]+)(.*)/);
    if (!block) return undefined;
    const n = block[1] === "head" ? level : Number(block[1]) || level;
    if (block[2] === "/hash") return blockHash(n);
    if (block[2].startsWith("/header")) return header(n);
    if (block[2] === "/context/constants") return { minimal_block_delay: "1" };
    if (block[2] === "") {
      const hash = ops.get(n);
      const contents = [{ kind: "transaction", metadata: { operation_result: { status: "applied" } } }];
      return { hash: blockHash(n), header: header(n), metadata: {}, operations: [[], [], [], hash ? [{ hash, contents }] : []] };
    }
    return undefined;
  };

  const files = new Map<string, Buffer>();
  const server = createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "*");
    res.setHeader("content-type", "application/json");
    if (req.method === "OPTIONS") return void res.end();
    if (req.url!.startsWith("/api/v0/add")) {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const form = await new Response(Buffer.concat(chunks), { headers: { "content-type": req.headers["content-type"]! } }).formData();
      const file = Buffer.from(await (form.get("file") as File).arrayBuffer());
      files.set(cidOf(file), file);
      return void res.end(JSON.stringify({ Hash: cidOf(file) }));
    }
    const body = answer(req.method!, req.url!.split("?")[0]);
    if (body === undefined) {
      res.statusCode = 404;
      console.log(`test node: nothing for ${req.method} ${req.url}`);
    }
    res.end(JSON.stringify(body ?? { error: "not served by the test node" }));
  });
  server.listen(port, "127.0.0.1");
  return { stop: () => server.close(), files };
}
