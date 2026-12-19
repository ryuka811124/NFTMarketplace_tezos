"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Item } from "@terrastra/shared";
import { get, type Page } from "./api";

/** Items of a query, page by page. A new query replaces the list once it arrives. */
export function useItemPages(base: string) {
  const [state, setState] = useState<{ items: Item[]; total: number; next: number | null } | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(true);
  const current = useRef(base);

  useEffect(() => {
    current.current = base;
    setBusy(true);
    // Wait a moment, so typing in a filter sends one request and not one per key.
    const t = setTimeout(() => {
      get<Page>(base).then(
        (p) => {
          if (current.current !== base) return;
          setState({ items: p.items, total: p.total, next: p.nextOffset });
          setError(null);
          setBusy(false);
        },
        (err: Error) => {
          if (current.current !== base) return;
          setError(err);
          setBusy(false);
        },
      );
    }, 120);
    return () => clearTimeout(t);
  }, [base]);

  const more = useCallback(() => {
    if (state?.next == null || busy) return;
    setBusy(true);
    get<Page>(`${base}${base.includes("?") ? "&" : "?"}offset=${state.next}`)
      .then((p) => {
        if (current.current === base) setState((s) => s && { items: [...s.items, ...p.items], total: p.total, next: p.nextOffset });
      }, setError)
      .finally(() => setBusy(false));
  }, [base, busy, state]);

  return { items: state?.items ?? [], total: state?.total ?? 0, hasMore: state?.next != null, more, busy, first: state === null && !error, error };
}
