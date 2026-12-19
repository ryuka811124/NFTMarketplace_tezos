"use client";

import { useCallback, useState } from "react";
import { get } from "./api";
import type { Call } from "./calls";
import { useStore } from "./store";
import { explain, send, type TxPhase } from "./tx";

/**
 * Runs wallet operations for a component. `run` resolves to the operation hash,
 * or null if it did not go through (the reason is shown as a notice).
 */
export function useTx() {
  const store = useStore();
  const [phase, setPhase] = useState<TxPhase | null>(null);
  const { toast, refreshBalance } = store;
  const address = store.wallet?.address;

  const run = useCallback(
    async (title: string, calls: Call | Call[]) => {
      try {
        // Blocked addresses cannot trade here. Without an answer, nothing is sent.
        const { blocked } = await get<{ blocked: boolean }>(`/v1/accounts/${address}/screen`);
        if (blocked) throw new Error("This address may not use Terrastra.");
        const hash = await send(Array.isArray(calls) ? calls : [calls], (p) => setPhase(p));
        toast({ title, body: "Confirmed on Tezos.", tone: "ok", op: hash });
        refreshBalance();
        return hash;
      } catch (err) {
        toast({ title: "Not completed", body: explain(err), tone: "warn" });
        return null;
      } finally {
        setPhase(null);
      }
    },
    [toast, refreshBalance, address],
  );

  return { run, phase, busy: phase !== null, label: phase ? LABELS[phase] : null };
}

const LABELS: Record<TxPhase, string> = {
  sign: "Confirm in your wallet…",
  chain: "Waiting for the block…",
  index: "Updating Terrastra…",
  done: "Done",
};
