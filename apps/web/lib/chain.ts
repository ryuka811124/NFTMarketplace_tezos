// Network settings, from NEXT_PUBLIC_* variables at build time.

export type TezosNetwork = "mainnet" | "shadownet";

export const NETWORK: TezosNetwork = process.env.NEXT_PUBLIC_TEZOS_NETWORK === "mainnet" ? "mainnet" : "shadownet";

export const RPC_URL =
  process.env.NEXT_PUBLIC_TEZOS_RPC || (NETWORK === "mainnet" ? "https://rpc.tzkt.io/mainnet" : "https://rpc.shadownet.teztnets.com");

/** The Terrastra API. Empty: the site runs on its built-in demo data. */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");
