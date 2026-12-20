// Wallets offered in the Connect Wallet modal, and the functions the app uses
// to talk to them. Every tile opens the Beacon (octez.connect) wallet picker,
// which also lists Umami, mobile wallets by QR code and MetaMask through the
// Tezos Snap. Taquito and Beacon load only in the browser, on first use.

import type { BeaconWallet } from "@taquito/beacon-wallet";
import { micheline } from "@terrastra/shared";
import { NETWORK } from "./chain";
import { rpcUrl } from "./rpc";

export type WalletId = "temple" | "kukai" | "metamask";

export interface WalletInfo {
  id: WalletId;
  name: string;
  icon: string; // official icon, served from public/wallets
  color: string; // brand colour, used for the hover glow
  plate?: string; // background for icons that come without their own tile
}

export const WALLETS: WalletInfo[] = [
  { id: "temple", name: "Temple", icon: "/wallets/temple.png", color: "#ff7a2f", plate: "#ffffff" },
  { id: "kukai", name: "Kukai", icon: "/wallets/kukai.png", color: "#4b6bfb" },
  // MetaMask signs Tezos operations through the Tezos Wallet Snap.
  { id: "metamask", name: "MetaMask", icon: "/wallets/metamask.svg", color: "#f6851b" },
];

export const walletById = (id: WalletId) => WALLETS.find((w) => w.id === id)!;

export interface ConnectedAccount {
  address: string;
  publicKey: string;
  /** The wallet's own name, as Beacon reports it. */
  walletName: string;
}

let walletPromise: Promise<BeaconWallet> | null = null;

/** The one Beacon wallet client for this page, created on first use. */
export function getWallet(): Promise<BeaconWallet> {
  if (typeof window === "undefined") return Promise.reject(new Error("wallets are only available in the browser"));
  walletPromise ??= (async () => {
    const { BeaconWallet } = await import("@taquito/beacon-wallet");
    const { NetworkType } = await import("@ecadlabs/beacon-types");
    return new BeaconWallet({
      name: "Terrastra",
      iconUrl: `${window.location.origin}/brand/terrastra-mark.png`,
      network: { type: NETWORK === "mainnet" ? NetworkType.MAINNET : NetworkType.SHADOWNET, rpcUrl: await rpcUrl() },
    });
  })();
  return walletPromise;
}

async function accountOf(wallet: BeaconWallet): Promise<ConnectedAccount | null> {
  const active = await wallet.client.getActiveAccount();
  if (!active) return null;
  return { address: active.address, publicKey: active.publicKey ?? "", walletName: active.origin?.id ?? "Wallet" };
}

/** Ask the user to connect. Throws when they cancel or the wallet refuses. */
export async function connectWallet(_preferred?: WalletId): Promise<ConnectedAccount> {
  const wallet = await getWallet();
  await wallet.requestPermissions();
  const account = await accountOf(wallet);
  if (!account) throw new Error("No account was shared by the wallet");
  return account;
}

/** The account from an earlier visit, if the wallet still grants it. */
export async function restoreWallet(): Promise<ConnectedAccount | null> {
  try {
    return await accountOf(await getWallet());
  } catch {
    return null;
  }
}

export async function disconnectWallet() {
  if (!walletPromise) return;
  try {
    await (await walletPromise).clearActiveAccount();
  } catch {
    // already disconnected
  }
}

/** Ask the wallet to sign a readable message. Returns the signature. */
export async function signMessage(message: string): Promise<string> {
  const wallet = await getWallet();
  const { SigningType } = await import("@ecadlabs/beacon-types");
  const { signature } = await wallet.client.requestSignPayload({ signingType: SigningType.MICHELINE, payload: micheline(message) });
  return signature;
}

/** Spendable balance in tez, read from the RPC node. */
export async function getBalance(address: string): Promise<number> {
  const res = await fetch(`${await rpcUrl()}/chains/main/blocks/head/context/contracts/${address}/balance`);
  if (!res.ok) throw new Error(`balance request failed (${res.status})`);
  return Number(await res.json()) / 1_000_000;
}
