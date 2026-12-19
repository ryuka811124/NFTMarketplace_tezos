"use client";

// The collections and site settings every page needs, fetched once by the
// server and refreshed in the browser.

import { createContext, useCallback, useContext, useMemo } from "react";
import type { Collection, Item } from "@terrastra/shared";
import type { SiteConfig } from "./api";
import { useApi } from "./use-api";

interface Catalog {
  collections: Collection[];
  bySlug: Map<string, Collection>;
  config: SiteConfig;
  loading: boolean;
  /** The API could not be reached and there is nothing to show. */
  down: boolean;
  retry(): void;
}

const DEFAULT_CONFIG: SiteConfig = { network: "shadownet", feeBps: 150, contracts: { marketplace: null, studio: null, gameStudio: null, drops: null, registry: null, rent: null }, media: { maxMb: 50, minting: false }, xtzUsd: { usd: 0.22, at: null } };

const CatalogCtx = createContext<Catalog | null>(null);

export function CatalogProvider({ initial, children }: { initial: { collections: Collection[] | null; config: SiteConfig | null }; children: React.ReactNode }) {
  const list = useApi<{ collections: Collection[] }>("/v1/collections", { initial: initial.collections && { collections: initial.collections }, every: 60_000 });
  const conf = useApi<SiteConfig>("/v1/config", { initial: initial.config, every: 60_000 });
  const { refresh } = list;
  const value = useMemo<Catalog>(() => {
    const collections = list.data?.collections ?? [];
    return {
      collections,
      bySlug: new Map(collections.map((c) => [c.slug, c])),
      config: conf.data ?? DEFAULT_CONFIG,
      loading: list.loading,
      down: !list.data && !!list.error,
      retry: refresh,
    };
  }, [list.data, list.loading, list.error, conf.data, refresh]);
  return <CatalogCtx.Provider value={value}>{children}</CatalogCtx.Provider>;
}

export function useCatalog() {
  const c = useContext(CatalogCtx);
  if (!c) throw new Error("useCatalog outside CatalogProvider");
  return c;
}

export const useCollection = (slug: string | undefined) => {
  const { bySlug } = useCatalog();
  return slug == null ? undefined : bySlug.get(slug);
};

/** Converts tez to USD at the current rate. */
export function useUsd() {
  const { usd } = useCatalog().config.xtzUsd;
  return useCallback((tez: number) => tez * usd, [usd]);
}

/** Items by key ("slug:id"), in the order asked for. Unknown keys are left out. */
export function useItems(keys: string[]) {
  const path = keys.length ? `/v1/items?limit=200&keys=${[...keys].sort().map(encodeURIComponent).join(",")}` : null;
  const { data, loading } = useApi<{ items: Item[] }>(path);
  const joined = keys.join(",");
  return useMemo(() => {
    const byKey = new Map(data?.items.map((i) => [i.key, i]));
    return { items: joined ? joined.split(",").flatMap((k) => byKey.get(k) ?? []) : [], loading };
  }, [data, joined, loading]);
}
