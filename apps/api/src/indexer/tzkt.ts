// A small typed client for the parts of the TzKT API the indexer reads.
// Response shapes checked against api.tzkt.io on 2026-12-19.

export interface TzktAccount {
  address: string;
  alias?: string;
}

export interface TzktTokenMetadata {
  name?: string;
  description?: string;
  displayUri?: string;
  artifactUri?: string;
  thumbnailUri?: string;
  attributes?: { name: string; value: unknown }[];
  royalties?: { decimals: string | number; shares: Record<string, string | number> };
  [key: string]: unknown;
}

export interface TzktTransfer {
  id: number;
  level: number;
  timestamp: string;
  token: { contract: TzktAccount; tokenId: string; metadata?: TzktTokenMetadata };
  from?: TzktAccount;
  to?: TzktAccount;
  amount: string;
  transactionId?: number;
  originationId?: number;
  migrationId?: number;
}

export interface TzktToken {
  id: number;
  contract: TzktAccount;
  tokenId: string;
  metadata?: TzktTokenMetadata;
  firstLevel: number;
  lastLevel: number;
}

export interface TzktEvent<P = unknown> {
  id: number;
  level: number;
  timestamp: string;
  contract: TzktAccount;
  tag: string;
  payload: P;
  transactionId?: number;
}

export interface Tzkt {
  headLevel(): Promise<number>;
  firstActivity(contract: string): Promise<number | null>;
  transfers(q: { contracts: string[]; fromLevel: number; toLevel: number; afterId?: number; limit: number }): Promise<TzktTransfer[]>;
  tokens(q: { contracts: string[]; fromLevel: number; toLevel: number; afterId?: number; limit: number }): Promise<TzktToken[]>;
  events(q: { contracts: string[]; fromLevel: number; toLevel: number; afterId?: number; limit: number }): Promise<TzktEvent[]>;
  operationHashes(ids: number[]): Promise<Map<number, string>>;
  usdQuotes(levels: number[]): Promise<Map<number, number>>;
}

export interface WalletFacts {
  firstSeen: string | null;
  funder: string | null;
  funderShared: boolean;
}

/** Wallets that sent more transactions than this belong to an exchange or another service. */
const SERVICE_TRANSACTIONS = 5_000;

/** When a wallet was first used, and who sent it tez first. */
export async function walletFacts(baseUrl: string, address: string): Promise<WalletFacts> {
  type Account = { type: string; alias?: string; firstActivityTime?: string; numTransactions?: number };
  const get = async <T>(path: string) => {
    const res = await fetch(new URL(`/v1/${path}`, baseUrl), { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`TzKT ${res.status} for ${path.split("?")[0]}`);
    return (await res.json()) as T;
  };
  const [me, [first]] = await Promise.all([
    get<Account>(`accounts/${address}`),
    get<TzktAccount[]>(`operations/transactions?target=${address}&amount.gt=0&status=applied&sort.asc=id&limit=1&select=sender`),
  ]);
  const funder = first ?? null;
  const from = funder && (await get<Account>(`accounts/${funder.address}`));
  return {
    firstSeen: me.firstActivityTime ?? null,
    funder: funder?.address ?? null,
    funderShared: !!from && (from.type !== "user" || !!from.alias || (from.numTransactions ?? 0) > SERVICE_TRANSACTIONS),
  };
}

export function tzktClient(baseUrl: string, opts: { retries?: number; timeoutMs?: number } = {}): Tzkt {
  const retries = opts.retries ?? 3;
  const timeoutMs = opts.timeoutMs ?? 20_000;

  async function get<T>(path: string, params: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(`/v1/${path}`, baseUrl);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
        if (res.status === 429 || res.status >= 500) throw new Error(`TzKT ${res.status} for ${url.pathname}`);
        if (!res.ok) throw Object.assign(new Error(`TzKT ${res.status} for ${url.pathname}`), { fatal: true });
        // TzKT has nothing at that address.
        if (res.status === 204) return null as T;
        return (await res.json()) as T;
      } catch (err) {
        if ((err as { fatal?: boolean }).fatal) throw err;
        lastError = err;
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      }
    }
    throw lastError;
  }

  const levelRange = (fromLevel: number, toLevel: number) => ({ "level.ge": fromLevel, "level.le": toLevel });

  return {
    async headLevel() {
      return (await get<{ level: number }>("head", {})).level;
    },
    async firstActivity(contract) {
      // An outage must not pass for "nothing happened yet": earlier blocks would be skipped for good.
      const c = await get<{ firstActivity?: number } | null>(`contracts/${contract}`, { select: "firstActivity" });
      return typeof c === "number" ? c : (c?.firstActivity ?? null);
    },
    transfers: ({ contracts, fromLevel, toLevel, afterId, limit }) =>
      get("tokens/transfers", {
        "token.contract.in": contracts.join(","),
        ...levelRange(fromLevel, toLevel),
        "id.gt": afterId,
        "sort.asc": "id",
        limit,
      }),
    tokens: ({ contracts, fromLevel, toLevel, afterId, limit }) =>
      get("tokens", {
        "contract.in": contracts.join(","),
        "lastLevel.ge": fromLevel,
        "lastLevel.le": toLevel,
        "id.gt": afterId,
        "sort.asc": "id",
        select: "id,contract,tokenId,metadata,firstLevel,lastLevel",
        limit,
      }),
    events: ({ contracts, fromLevel, toLevel, afterId, limit }) =>
      get("contracts/events", { "contract.in": contracts.join(","), ...levelRange(fromLevel, toLevel), "id.gt": afterId, "sort.asc": "id", limit }),
    async operationHashes(ids) {
      const out = new Map<number, string>();
      for (let i = 0; i < ids.length; i += 500) {
        const rows = await get<{ id: number; hash: string }[]>("operations/transactions", {
          "id.in": ids.slice(i, i + 500).join(","),
          select: "id,hash",
          limit: 500,
        });
        for (const r of rows) out.set(r.id, r.hash);
      }
      return out;
    },
    async usdQuotes(levels) {
      const out = new Map<number, number>();
      for (let i = 0; i < levels.length; i += 500) {
        const rows = await get<{ level: number; usd: number }[]>("quotes", {
          "level.in": levels.slice(i, i + 500).join(","),
          select: "level,usd",
          limit: 500,
        });
        for (const r of rows) out.set(r.level, r.usd);
      }
      return out;
    },
  };
}
