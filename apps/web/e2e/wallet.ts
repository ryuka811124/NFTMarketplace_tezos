// The wallet used by the end-to-end tests, in place of lib/wallets.ts when the
// site is built with E2E_WALLET=1. It approves everything, with a key that
// holds nothing, and records what it was asked to send.

import { InMemorySigner } from "@taquito/signer";
import { micheline } from "@terrastra/shared";
import { getBalance, WALLETS, walletById, type ConnectedAccount, type WalletId, type WalletInfo } from "../lib/wallets";
import { TEST_KEY } from "./fixture";

export { getBalance, WALLETS, walletById };
export type { ConnectedAccount, WalletId, WalletInfo };

const signer = new InMemorySigner(TEST_KEY);
const sent: unknown[] = [];
if (typeof window !== "undefined") Object.assign(window, { e2eSent: sent });

const granted = () => localStorage.getItem("e2e.wallet") === "1";

export const getWallet = async () => ({
  getPKH: () => signer.publicKeyHash(),
  getPK: () => signer.publicKey(),
  mapTransferParamsToWalletParams: async (p: () => Promise<unknown>) => p(),
  sendOperations: async (params: unknown[]) => {
    if (localStorage.getItem("e2e.refuse")) throw Object.assign(new Error("Aborted"), { name: "AbortedBeaconError" });
    sent.push(params);
    const res = await fetch(`${process.env.NEXT_PUBLIC_TEZOS_RPC}/e2e/send`, { method: "POST" });
    return (await res.json()) as string;
  },
});

const account = async (): Promise<ConnectedAccount> => ({ address: await signer.publicKeyHash(), publicKey: await signer.publicKey(), walletName: "Test wallet" });

export async function connectWallet(_preferred?: WalletId) {
  localStorage.setItem("e2e.wallet", "1");
  return account();
}
export const restoreWallet = async () => (granted() ? account() : null);
export const disconnectWallet = async () => localStorage.removeItem("e2e.wallet");
export const signMessage = async (message: string) => (await signer.sign(micheline(message))).prefixSig;
