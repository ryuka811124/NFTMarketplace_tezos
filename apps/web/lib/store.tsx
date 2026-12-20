"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Item } from "./data";
import { api } from "./api";
import { disconnectWallet, getBalance, restoreWallet, signMessage, type ConnectedAccount } from "@/lib/wallets";

export type WalletProvider = string; // wallet display name, e.g. "Temple"

export interface Wallet {
  address: string;
  publicKey: string;
  provider: WalletProvider;
  balance: number; // tez
  /** Signed in to the Terrastra API with this wallet. */
  signedIn: boolean;
}

export interface Toast {
  id: number;
  title: string;
  body?: string;
  tone?: "ok" | "info" | "warn";
  /** Operation hash, shown as a link to the explorer. */
  op?: string;
}

export interface MyOffer {
  key: string;
  amount: number;
  expires: string;
  agoMin: number;
}

interface Persisted {
  wallet: Wallet | null;
  verified: boolean;
  cart: string[];
  owned: string[];
  listings: Record<string, number>;
  watch: string[];
  liked: string[];
  offers: MyOffer[];
  minted: { name: string; seed: number; kind: string }[];
}

const EMPTY: Persisted = { wallet: null, verified: false, cart: [], owned: [], listings: {}, watch: [], liked: [], offers: [], minted: [] };
const LS_KEY = "terrastra.v2";

interface Ctx extends Persisted {
  hydrated: boolean;
  toasts: Toast[];
  walletOpen: boolean;
  cartOpen: boolean;
  kycOpen: boolean;
  checkout: string[] | null;
  setWalletOpen(v: boolean): void;
  setCartOpen(v: boolean): void;
  setKycOpen(v: boolean): void;
  connect(account: ConnectedAccount): Promise<void>;
  /** Sign in to the API with the connected wallet (asks the wallet to sign). */
  signIn(): Promise<boolean>;
  disconnect(): void;
  setVerified(v: boolean): void;
  toggleCart(key: string): void;
  removeFromCart(key: string): void;
  clearCart(): void;
  startCheckout(keys: string[]): void;
  closeCheckout(): void;
  /** Records a simulated purchase of demo listings in this browser. */
  completePurchase(keys: string[]): void;
  list(key: string, price: number): void;
  unlist(key: string): void;
  toggleWatch(slug: string): void;
  toggleLike(key: string): void;
  placeOffer(o: Omit<MyOffer, "agoMin">): void;
  addMinted(m: { name: string; seed: number; kind: string }): void;
  requireSignIn: (fn: () => void) => void;
  /** Read the wallet's balance again, after an operation. */
  refreshBalance(): void;
  toast(t: Omit<Toast, "id">): void;
  dismiss(id: number): void;
  /** effective view of an item after local actions (purchases, listings) */
  view(item: Item): Item;
  /** run fn now if wallet connected, otherwise open the wallet modal */
  requireWallet(fn?: () => void): boolean;
}

const StoreCtx = createContext<Ctx | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [s, setS] = useState<Persisted>(EMPTY);
  const [hydrated, setHydrated] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [walletOpen, setWalletOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [kycOpen, setKycOpen] = useState(false);
  const [checkout, setCheckout] = useState<string[] | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const tid = useRef(1);
  const latest = useRef(s);
  latest.current = s;

  // The wallet of the last visit, until it answers. It stays saved meanwhile, so
  // leaving the page at that moment does not disconnect it.
  const restoring = useRef<Wallet | null>(null);
  useEffect(() => {
    let saved: Persisted = EMPTY;
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) saved = { ...EMPTY, ...JSON.parse(raw) };
    } catch {}
    // A wallet is only kept if the wallet itself still grants this site access.
    setS({ ...saved, wallet: null });
    setHydrated(true);
    if (!saved.wallet) return;
    const remembered = saved.wallet;
    restoring.current = remembered;
    restoreWallet().then(async (account) => {
      if (!account || account.address !== remembered.address) {
        restoring.current = null;
        setS((x) => ({ ...x })); // saves that there is no wallet
        if (pending.current) setWalletOpen(true);
        return;
      }
      const me = await api.me().catch(() => null);
      const signedIn = me?.profile.address === account.address;
      // The user may have connected another wallet in the meantime.
      if (!restoring.current) return;
      restoring.current = null;
      const wallet: Wallet = { ...remembered, publicKey: account.publicKey, signedIn };
      // For a click that comes before the page is drawn again.
      latest.current = { ...latest.current, wallet };
      setS((x) => ({
        ...x,
        wallet,
        ...(me && signedIn ? { watch: me.watchlist, liked: me.likes } : {}),
      }));
      getBalance(account.address)
        .then((balance) => setS((x) => (x.wallet?.address === account.address ? { ...x, wallet: { ...x.wallet, balance } } : x)))
        .catch(() => {});
      const fn = pending.current;
      pending.current = null;
      if (!fn) return;
      // It may have been asked for again, because this took long.
      setWalletOpen(false);
      setTimeout(fn, 50);
    });
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ ...s, wallet: s.wallet ?? restoring.current }));
    } catch {}
  }, [s, hydrated]);

  const toast = useCallback((t: Omit<Toast, "id">) => {
    const id = tid.current++;
    setToasts((x) => [...x, { id, ...t }]);
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), t.op ? 12_000 : 4800);
  }, []);
  const dismiss = useCallback((id: number) => setToasts((x) => x.filter((y) => y.id !== id)), []);

  const requireWallet = useCallback(
    (fn?: () => void) => {
      if (latest.current.wallet) {
        fn?.();
        return true;
      }
      pending.current = fn ?? null;
      // A wallet from the last visit is about to answer: go on when it does.
      if (!restoring.current) setWalletOpen(true);
      else setTimeout(() => restoring.current && pending.current && setWalletOpen(true), 5_000);
      return false;
    },
    []
  );

  /** Sign in to the API and merge the account's watchlist and likes with this browser's. */
  const signIn = useCallback(async () => {
    const w = latest.current.wallet;
    if (!w) return false;
    try {
      const challenge = await api.nonce(w.address);
      const signature = await signMessage(challenge.message);
      await api.verify({ address: w.address, nonce: challenge.nonce, publicKey: w.publicKey, signature });
      const me = await api.me();
      const local = latest.current;
      // Keep anything saved in this browser before signing in.
      await Promise.allSettled([
        ...local.watch.filter((slug) => !me.watchlist.includes(slug)).map((slug) => api.watch(slug, true)),
        ...local.liked.filter((key) => !me.likes.includes(key)).map((key) => api.like(key, true)),
      ]);
      setS((x) => ({
        ...x,
        wallet: x.wallet && { ...x.wallet, signedIn: true },
        watch: [...new Set([...me.watchlist, ...x.watch])],
        liked: [...new Set([...me.likes, ...x.liked])],
      }));
      toast({ title: "Signed in", body: "Your watchlist and likes now follow your wallet.", tone: "ok" });
      return true;
    } catch (err) {
      toast({ title: "Not signed in", body: err instanceof Error ? err.message : "The wallet did not sign.", tone: "warn" });
      return false;
    }
  }, [toast]);

  const connect = useCallback(
    async (account: ConnectedAccount) => {
      const wallet: Wallet = { address: account.address, publicKey: account.publicKey, provider: account.walletName, balance: 0, signedIn: false };
      restoring.current = null;
      latest.current = { ...latest.current, wallet };
      setS((x) => ({ ...x, wallet }));
      setWalletOpen(false);
      toast({ title: `Connected with ${account.walletName}`, tone: "ok" });
      getBalance(account.address)
        .then((balance) => setS((x) => (x.wallet?.address === account.address ? { ...x, wallet: { ...x.wallet, balance } } : x)))
        .catch(() => toast({ title: "Balance unavailable", body: "The Tezos node did not answer. Try again shortly.", tone: "warn" }));
      await signIn();
      const fn = pending.current;
      pending.current = null;
      if (fn) setTimeout(fn, 50);
    },
    [toast, signIn]
  );

  /** Like requireWallet, for what belongs to an account: signs in as well. */
  const requireSignIn = useCallback(
    (fn: () => void) =>
      void requireWallet(async () => {
        if (latest.current.wallet?.signedIn || (await signIn())) fn();
      }),
    [requireWallet, signIn],
  );

  const refreshBalance = useCallback(() => {
    const address = latest.current.wallet?.address;
    if (!address) return;
    getBalance(address)
      .then((balance) => setS((x) => (x.wallet?.address === address ? { ...x, wallet: { ...x.wallet, balance } } : x)))
      .catch(() => {});
  }, []);

  const value = useMemo<Ctx>(
    () => ({
      ...s,
      hydrated,
      toasts,
      walletOpen,
      cartOpen,
      kycOpen,
      checkout,
      setWalletOpen,
      setCartOpen,
      setKycOpen,
      connect,
      signIn,
      disconnect: () => {
        const wasSignedIn = s.wallet?.signedIn;
        setS((x) => ({ ...x, wallet: null, verified: false }));
        void disconnectWallet();
        if (wasSignedIn) void api.logout().catch(() => {});
        toast({ title: "Wallet disconnected", tone: "info" });
      },
      setVerified: (v) => setS((x) => ({ ...x, verified: v })),
      toggleCart: (key) =>
        setS((x) => {
          const has = x.cart.includes(key);
          return { ...x, cart: has ? x.cart.filter((k) => k !== key) : [...x.cart, key] };
        }),
      removeFromCart: (key) => setS((x) => ({ ...x, cart: x.cart.filter((k) => k !== key) })),
      clearCart: () => setS((x) => ({ ...x, cart: [] })),
      startCheckout: (keys) => {
        setCartOpen(false);
        setCheckout(keys);
      },
      closeCheckout: () => setCheckout(null),
      completePurchase: (keys) =>
        setS((x) => {
          const listings = { ...x.listings };
          keys.forEach((k) => delete listings[k]);
          return {
            ...x,
            owned: [...new Set([...x.owned, ...keys])],
            cart: x.cart.filter((k) => !keys.includes(k)),
            listings,
          };
        }),
      list: (key, price) => setS((x) => ({ ...x, listings: { ...x.listings, [key]: price } })),
      unlist: (key) =>
        setS((x) => {
          const listings = { ...x.listings };
          delete listings[key];
          return { ...x, listings };
        }),
      toggleWatch: (slug) => {
        const on = !s.watch.includes(slug);
        setS((x) => ({ ...x, watch: on ? [...x.watch, slug] : x.watch.filter((w) => w !== slug) }));
        if (s.wallet?.signedIn) {
          api.watch(slug, on).catch(() => {
            setS((x) => ({ ...x, watch: on ? x.watch.filter((w) => w !== slug) : [...x.watch, slug] }));
            toast({ title: "Watchlist not saved", body: "Check your connection and try again.", tone: "warn" });
          });
        }
      },
      toggleLike: (key) => {
        const on = !s.liked.includes(key);
        setS((x) => ({ ...x, liked: on ? [...x.liked, key] : x.liked.filter((w) => w !== key) }));
        if (s.wallet?.signedIn) {
          api.like(key, on).catch(() => {
            setS((x) => ({ ...x, liked: on ? x.liked.filter((w) => w !== key) : [...x.liked, key] }));
            toast({ title: "Like not saved", body: "Check your connection and try again.", tone: "warn" });
          });
        }
      },
      placeOffer: (o) => setS((x) => ({ ...x, offers: [{ ...o, agoMin: 0 }, ...x.offers] })),
      addMinted: (m) => setS((x) => ({ ...x, minted: [m, ...x.minted] })),
      toast,
      refreshBalance,
      requireSignIn,
      dismiss,
      requireWallet,
      view: (item) => {
        const mine = s.owned.includes(item.key);
        if (!mine) return item;
        return { ...item, owner: s.wallet?.address ?? item.owner, price: s.listings[item.key] ?? null };
      },
    }),
    [s, hydrated, toasts, walletOpen, cartOpen, kycOpen, checkout, connect, signIn, toast, refreshBalance, dismiss, requireWallet, requireSignIn]
  );

  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>;
}

export function useStore() {
  const c = useContext(StoreCtx);
  if (!c) throw new Error("useStore outside provider");
  return c;
}

/** The connected wallet holds this item (or bought it in demo mode). */
export function isMine(store: Pick<Ctx, "owned" | "wallet">, item: Item) {
  return store.owned.includes(item.key) || (!!store.wallet && item.owner === store.wallet.address);
}
