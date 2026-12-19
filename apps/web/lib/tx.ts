// Sends contract calls through the connected wallet and follows them until the
// API has indexed the block they landed in. Browser only.

import type { Call } from "./calls";
import { get } from "./api";
import { NETWORK } from "./chain";
import { rpcUrl } from "./rpc";
import { toArgs } from "./tx-args";
import { invalidate } from "./use-api";
import { getWallet } from "@/lib/wallets";

export const explorerUrl = (hashOrAddress: string) => `https://${NETWORK === "mainnet" ? "" : "shadownet."}tzkt.io/${hashOrAddress}`;

async function toolkit() {
  const [{ TezosToolkit }, wallet] = await Promise.all([import("@taquito/taquito"), getWallet()]);
  const tezos = new TezosToolkit(await rpcUrl());
  tezos.setWalletProvider(wallet);
  return tezos;
}

export type TxPhase = "sign" | "chain" | "index" | "done";

/**
 * Ask the wallet to sign the calls as one operation, wait for its block, then
 * wait until the site's data includes that block. Returns the operation hash.
 */
export async function send(calls: Call[], onPhase: (phase: TxPhase, hash?: string) => void = () => {}): Promise<string> {
  onPhase("sign");
  const [tezos, { MichelsonMap }] = await Promise.all([toolkit(), import("@taquito/michelson-encoder")]);
  const batch = tezos.wallet.batch();
  for (const c of calls) {
    const contract = await tezos.wallet.at(c.to);
    const method = contract.methodsObject[c.entrypoint];
    if (!method) throw new Error(`${c.to} has no ${c.entrypoint} entrypoint`);
    batch.withContractCall(method(toArgs(c.args, MichelsonMap as never) as never), { amount: c.mutez ?? 0, mutez: true });
  }
  const op = await batch.send();
  onPhase("chain", op.opHash);
  const done = await op.confirmation(1);
  if (!done) throw new Error("The operation was sent, but its confirmation could not be read. Check it on the explorer before trying again.");
  if ((await op.status()) !== "applied") throw new Error("The network rejected the operation. Nothing was exchanged; only the network fee was spent.");
  onPhase("index", op.opHash);
  await waitIndexed(Number(done.block.header.level));
  invalidate();
  onPhase("done", op.opHash);
  return op.opHash;
}

/** Wait, up to 90 seconds, until the API has indexed a block. */
export async function waitIndexed(level: number, timeoutMs = 90_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const s = await get<{ level: number | null }>("/v1/indexer").catch(() => null);
    if (s?.level != null && s.level >= level) return true;
    await new Promise((r) => setTimeout(r, 3_000));
  }
  return false;
}

/** The contracts' failure codes, in words. */
const REASONS: Record<string, string> = {
  WRONG_AMOUNT: "The price changed while you were signing. Check it and try again.",
  NO_LISTING: "This listing has already been sold or cancelled.",
  NOT_ENOUGH_UNITS: "Fewer units are left than you asked for.",
  OWN_LISTING: "This is your own listing.",
  EXPIRED: "It has expired.",
  PAUSED: "Trading is paused at the moment.",
  UNKNOWN_COLLECTION: "This collection is not open for trading yet.",
  COLLECTION_INACTIVE: "Trading in this collection has been stopped.",
  NO_OFFER: "This offer has already been accepted or withdrawn.",
  WRONG_TOKEN: "The offer does not cover this token.",
  OWN_OFFER: "This is your own offer.",
  TOO_MANY_TOKENS: "A trait offer can cover at most 500 items. Add another trait to narrow it.",
  FA2_NOT_OPERATOR: "The seller has withdrawn this item from sale.",
  FA2_INSUFFICIENT_BALANCE: "The seller no longer holds this item.",
  RECEIVER_NOT_VERIFIED: "The receiving address is not verified to hold this property.",
  SENDER_BLOCKED: "This address may not transfer property units.",
  LOCKED_UP: "These units are still in their lock-up period.",
  NOT_STARTED: "The drop has not started yet.",
  ENDED: "The drop has ended.",
  DROP_STOPPED: "The drop has been stopped.",
  SOLD_OUT: "Not enough units are left.",
  WALLET_LIMIT: "That would go over the limit per wallet.",
  NOTHING_TO_CLAIM: "This rent has already been collected.",
  OVER_SUPPLY: "That is more than the token's maximum supply.",
  METADATA_FROZEN: "The creator has frozen this token's metadata.",
};

/** A wallet or contract error as a sentence. */
export function explain(err: unknown): string {
  let text = "";
  try {
    text = `${err instanceof Error ? `${err.name} ${err.message}` : ""} ${JSON.stringify(err)}`;
  } catch {
    text = String(err);
  }
  for (const [code, words] of Object.entries(REASONS)) if (new RegExp(`\\b${code.replace(".", "\\.")}\\b`).test(text)) return words;
  if (/abort|reject|denied|not_granted|cancel/i.test(text)) return "You cancelled it in the wallet.";
  if (/balance_too_low|subtraction_underflow|empty_implicit/i.test(text)) return "The wallet does not hold enough tez.";
  return err instanceof Error && err.message ? err.message.slice(0, 200) : "The wallet could not send it.";
}
