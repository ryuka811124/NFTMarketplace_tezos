// Tezos nodes: the first one that answers and is up to date.

import type { Config } from "./config";

let good: { url: string; until: number } | null = null;

export async function workingRpc(config: Pick<Config, "TEZOS_RPC_URLS">, now = Date.now()): Promise<string> {
  if (good && good.until > now && config.TEZOS_RPC_URLS.includes(good.url)) return good.url;
  const errors: string[] = [];
  for (const url of config.TEZOS_RPC_URLS) {
    try {
      const res = await fetch(`${url}/chains/main/blocks/head/header`, { signal: AbortSignal.timeout(5_000) });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const { timestamp } = (await res.json()) as { timestamp: string };
      if (now - Date.parse(timestamp) > 5 * 60_000) throw new Error("its last block is old");
      good = { url, until: now + 60_000 };
      return url;
    } catch (err) {
      errors.push(`${new URL(url).hostname}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  good = null;
  throw new Error(`no Tezos node answers (${errors.join("; ")})`);
}
