// Network settings, from NEXT_PUBLIC_* variables at build time.

export type TezosNetwork = "mainnet" | "shadownet";

export const NETWORK: TezosNetwork = process.env.NEXT_PUBLIC_TEZOS_NETWORK === "mainnet" ? "mainnet" : "shadownet";

const PUBLIC_NODES: Record<TezosNetwork, string[]> = {
  mainnet: ["https://rpc.tzkt.io/mainnet", "https://mainnet.smartpy.io"],
  shadownet: ["https://rpc.shadownet.teztnets.com", "https://rpc.tzkt.io/shadownet"],
};

/** Tezos nodes in order of preference. */
export const RPC_URLS: string[] = (process.env.NEXT_PUBLIC_TEZOS_RPC || "")
  .split(",")
  .map((s) => s.trim().replace(/\/$/, ""))
  .filter(Boolean);
if (!RPC_URLS.length) RPC_URLS.push(...PUBLIC_NODES[NETWORK]);

/** The Terrastra API the browser calls. */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000").replace(/\/$/, "");
