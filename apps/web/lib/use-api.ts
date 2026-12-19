"use client";

// A small cache for API reads. Components asking for the same path share one
// request, old data stays on screen while new data loads, and invalidate()
// refetches whatever is being shown.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { get } from "./api";

interface Entry {
  data?: unknown;
  error?: Error;
  at: number;
  promise?: Promise<void>;
}

const cache = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const notify = (path: string) => listeners.get(path)?.forEach((fn) => fn());

function load(path: string) {
  const prev = cache.get(path);
  if (prev?.promise) return prev.promise;
  const promise = get(path).then(
    (data) => void cache.set(path, { data, at: Date.now() }),
    (error: Error) => void cache.set(path, { data: prev?.data, error, at: Date.now() }),
  );
  cache.set(path, { ...prev, at: prev?.at ?? 0, promise });
  return promise.then(() => notify(path));
}

/** Refetch every path on screen that starts with `prefix`; forget the rest. */
export function invalidate(prefix = "/v1") {
  for (const path of [...cache.keys()]) {
    if (!path.startsWith(prefix)) continue;
    if (listeners.get(path)?.size) void load(path);
    else cache.delete(path);
  }
}

export interface ApiState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  refresh(): void;
}

/** Read a path. Pass null to wait. `initial` is data the server already fetched. */
export function useApi<T>(path: string | null, { ttl = 15_000, initial, every }: { ttl?: number; initial?: T | null; every?: number } = {}): ApiState<T> {
  const first = useRef(path);
  const subscribe = useCallback(
    (fn: () => void) => {
      if (!path) return () => {};
      const set = listeners.get(path) ?? new Set();
      listeners.set(path, set.add(fn));
      return () => void set.delete(fn);
    },
    [path],
  );
  const entry = useSyncExternalStore(subscribe, () => (path ? cache.get(path) : undefined), () => undefined);
  const serverData = initial != null && path === first.current ? initial : undefined;
  const data = (entry?.data as T | undefined) ?? serverData;

  useEffect(() => {
    if (!path) return;
    const e = cache.get(path);
    if (!e && serverData !== undefined) cache.set(path, { data: serverData, at: Date.now() });
    else if (!e || Date.now() - e.at > ttl) void load(path);
    if (!every) return;
    const t = setInterval(() => document.visibilityState === "visible" && void load(path), every);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ttl, every]);

  // Keep showing the last result while a new query (a changed filter) loads.
  const [last, setLast] = useState(data);
  if (data !== undefined && data !== last) setLast(data);

  return {
    data: data ?? (path ? last : undefined),
    error: entry?.error,
    loading: !!path && data === undefined && !entry?.error,
    refresh: useCallback(() => void (path && load(path)), [path]),
  };
}
