// Picks a working Tezos node. NEXT_PUBLIC_TEZOS_RPC may list several, separated
// by commas; the first that answers is used, and checked again every minute.

import { NETWORK, RPC_URLS } from "./chain";

let current: { url: string; at: number } | null = null;

async function healthy(url: string) {
  try {
    const res = await fetch(`${url}/chains/main/blocks/head/header/shell`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return false;
    const { timestamp } = (await res.json()) as { timestamp: string };
    // A node that stopped following the chain is as bad as one that is down.
    return Date.now() - new Date(timestamp).getTime() < 5 * 60_000;
  } catch {
    return false;
  }
}

export async function rpcUrl(): Promise<string> {
  if (current && Date.now() - current.at < 60_000) return current.url;
  for (const url of RPC_URLS) {
    if (await healthy(url)) {
      current = { url, at: Date.now() };
      return url;
    }
  }
  throw new Error(`No Tezos ${NETWORK} node is answering. Try again shortly.`);
}
