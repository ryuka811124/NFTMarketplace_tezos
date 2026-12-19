// Works out what an account paid, earned and gained, from its chain history.
//
// Units are sold in the order they were bought (first in, first out), per
// item. An item that arrived without a price (a gift, or a move between two
// wallets of one person) has an unknown cost: it is reported as unknown, never
// as zero, because that would invent a gain.

export interface LedgerEvent {
  id: number;
  ts: Date;
  kind: "sale" | "mint" | "transfer";
  /** The item: contract and token. */
  item: string;
  from: string;
  to: string;
  amount: number;
  /** Price of one unit. */
  priceMutez: number | null;
  /** USD for one tez at that time. */
  xtzUsd: number | null;
  /** Share of a sale that goes to the marketplace and the creator, in basis points. */
  costBps: number;
}

interface Lot {
  amount: number;
  priceMutez: number | null;
  usd: number | null;
}

export interface Entry extends LedgerEvent {
  /** Seen from the account. */
  side: "buy" | "mint" | "receive" | "sell" | "send";
  /** Sales only: what reached the seller, after fees. */
  netMutez: number | null;
  costMutez: number | null;
  gainMutez: number | null;
  netUsd: number | null;
  costUsd: number | null;
  gainUsd: number | null;
}

export interface Position {
  item: string;
  amount: number;
  /** What the units still held cost, or null if that is not known for all of them. */
  costMutez: number | null;
  costUsd: number | null;
}

/** Events must be in order, oldest first. */
export function ledger(account: string, events: LedgerEvent[]) {
  const lots = new Map<string, Lot[]>();
  const entries: Entry[] = [];
  for (const e of events) {
    if (e.from === e.to || (e.from !== account && e.to !== account)) continue;
    const queue = lots.get(e.item) ?? [];
    lots.set(e.item, queue);
    const none = { netMutez: null, costMutez: null, gainMutez: null, netUsd: null, costUsd: null, gainUsd: null };
    if (e.to === account) {
      const usd = e.priceMutez != null && e.xtzUsd != null ? (e.priceMutez / 1e6) * e.xtzUsd : null;
      queue.push({ amount: e.amount, priceMutez: e.priceMutez, usd });
      const paid = e.priceMutez == null ? null : e.priceMutez * e.amount;
      entries.push({ ...e, ...none, side: e.kind === "sale" ? "buy" : e.kind === "mint" ? "mint" : "receive", costMutez: paid, costUsd: usd == null ? null : usd * e.amount });
      continue;
    }
    // Units leave: take them from the oldest lots.
    let left = e.amount;
    let cost: number | null = 0;
    let costUsd: number | null = 0;
    while (left > 0) {
      const lot = queue[0];
      const n = lot ? Math.min(left, lot.amount) : left;
      cost = cost == null || lot?.priceMutez == null ? null : cost + lot.priceMutez * n;
      costUsd = costUsd == null || lot?.usd == null ? null : costUsd + lot.usd * n;
      left -= n;
      if (!lot) break;
      lot.amount -= n;
      if (!lot.amount) queue.shift();
    }
    if (e.kind !== "sale" || e.priceMutez == null) {
      entries.push({ ...e, ...none, side: "send", costMutez: cost, costUsd });
      continue;
    }
    const net = Math.round(e.priceMutez * e.amount * (1 - e.costBps / 10_000));
    const netUsd = e.xtzUsd == null ? null : (net / 1e6) * e.xtzUsd;
    entries.push({
      ...e,
      side: "sell",
      netMutez: net,
      costMutez: cost,
      gainMutez: cost == null ? null : net - cost,
      netUsd,
      costUsd,
      gainUsd: netUsd == null || costUsd == null ? null : netUsd - costUsd,
    });
  }
  const positions: Position[] = [...lots].flatMap(([item, queue]) => {
    const amount = queue.reduce((a, l) => a + l.amount, 0);
    if (!amount) return [];
    const sum = (pick: (l: Lot) => number | null) => queue.reduce<number | null>((a, l) => (a == null || pick(l) == null ? null : a + pick(l)! * l.amount), 0);
    return [{ item, amount, costMutez: sum((l) => l.priceMutez), costUsd: sum((l) => l.usd) }];
  });
  return { entries, positions };
}
