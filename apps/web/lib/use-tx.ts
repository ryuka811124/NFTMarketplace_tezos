"use client";

import { useCallback, useState } from "react";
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

  const run = useCallback(
    async (title: string, calls: Call | Call[]) => {
      try {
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
    [toast, refreshBalance],
  );

  return { run, phase, busy: phase !== null, label: phase ? LABELS[phase] : null };
}

const LABELS: Record<TxPhase, string> = {
  sign: "Confirm in your wallet…",
  chain: "Waiting for the block…",
  index: "Updating Terrastra…",
  done: "Done",
};
