"use client";

import Link from "next/link";
import { useState } from "react";
import { Copy, ShieldCheck, Wallet } from "lucide-react";
import Artwork from "@/components/Artwork";
import { CollectionCard, ItemCard } from "@/components/Cards";
import { CardSkeletons, Empty, Stat, Tez, Usd } from "@/components/ui";
import Portfolio from "@/components/Portfolio";
import OfferList from "@/components/OfferList";
import { ProfilePicture } from "@/components/ProfilePicture";
import type { AccountOffer, Page, PortfolioData, Profile } from "@/lib/api";
import { useCatalog, useItems } from "@/lib/catalog";
import { fmtUsd, shortAddr, type ArtStyle } from "@/lib/data";
import { useStore } from "@/lib/store";
import { useApi } from "@/lib/use-api";

type Tab = "collected" | "portfolio" | "created" | "offers" | "favorites" | "watchlist";
const STYLE: Record<string, ArtStyle> = { art: "strata", game: "dice", estate: "house" };
const PAL = ["#0E1B2C", "#FF6B3D", "#F4C98B", "#3FD9A0", "#9C8CFF", "#F3F0EA"];

export default function ProfilePage() {
  const s = useStore();
  const { collections, bySlug } = useCatalog();
  const [tab, setTab] = useState<Tab>("collected");
  const held = useApi<Page>(s.wallet ? `/v1/accounts/${s.wallet.address}/items?limit=200&sort=id` : null, { every: 30_000 });
  const me = useApi<{ profile: Profile }>(s.wallet ? `/v1/profiles/${s.wallet.address}` : null).data?.profile;
  const worth = useApi<PortfolioData>(s.wallet ? `/v1/accounts/${s.wallet.address}/portfolio` : null, { every: 60_000 }).data;
  // Items bought in demo mode live only in this browser.
  const demo = useItems(s.owned);
  const liked = useItems(s.liked);
  const created = useApi<Page>(s.wallet ? `/v1/accounts/${s.wallet.address}/items?by=creator&limit=200&sort=id` : null, { every: 30_000 }).data?.items ?? [];
  const made = useApi<{ offers: AccountOffer[] }>(s.wallet ? `/v1/accounts/${s.wallet.address}/offers` : null, { every: 30_000 }).data?.offers ?? [];
  const received = useApi<{ offers: AccountOffer[] }>(s.wallet ? `/v1/accounts/${s.wallet.address}/offers?side=received` : null, { every: 30_000 }).data?.offers ?? [];

  if (!s.hydrated) return <div className="min-h-[60vh]" />;
  if (!s.wallet)
    return (
      <div className="mx-auto max-w-xl px-4 pt-24 text-center">
        <div className="w-16 h-16 rounded-3xl bg-brand/15 text-brand grid place-items-center mx-auto">
          <Wallet className="w-7 h-7" />
        </div>
        <h1 className="display text-4xl font-bold mt-6">Your portfolio</h1>
        <p className="text-muted mt-3">Connect a Tezos wallet to see your property interests, game items and art in one place, along with the rent your properties pay out.</p>
        <button className="btn btn-primary h-12 px-6 mt-8" onClick={() => s.setWalletOpen(true)}>
          Connect wallet
        </button>
      </div>
    );

  const onChain = held.data?.items ?? [];
  const owned = [...onChain, ...demo.items.filter((d) => !onChain.some((o) => o.key === d.key))];
  const floorOf = (it: { slug: string }) => bySlug.get(it.slug)?.floor ?? 0;
  const value = (worth?.totals.value ?? 0) + owned.slice(onChain.length).reduce((a, it) => a + floorOf(it), 0);
  const amounts = new Map(worth?.positions.map((p) => [`${p.slug}:${p.tokenId}`, p.amount]));
  const annualIncomeUsd = owned.reduce((a, it) => {
    const e = bySlug.get(it.slug)?.estate;
    // A demo lot is one token that stands for many units.
    return a + (e ? (it.units ?? 1) * (amounts.get(`${it.slug}:${it.id}`) ?? 1) * e.unitPriceUsd * (e.targetYield / 100) : 0);
  }, 0);
  const grid = "grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4";

  const counts: Record<Tab, number | null> = { collected: owned.length, portfolio: null, created: created.length + s.minted.length, offers: s.offers.length + made.length + received.length, favorites: s.liked.length, watchlist: s.watch.length };

  return (
    <div>
      <div className="h-44 sm:h-56 relative overflow-hidden">
        <div className="absolute inset-0 glow-brand" />
        <div className="absolute inset-0 grid-bg" />
      </div>
      <div className="mx-auto max-w-[1480px] px-4 sm:px-6 -mt-16 relative">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div className="flex items-end gap-5">
            <ProfilePicture address={s.wallet.address} url={me?.avatarUrl} size={120} className="ring-4! ring-bg! shadow-2xl" />
            <div className="pb-2 min-w-0">
              <h1 className={`display text-3xl sm:text-4xl font-bold ${me?.displayName ? "" : "num"}`}>{me?.displayName ?? shortAddr(s.wallet.address)}</h1>
              <div className="mt-2 flex flex-wrap items-center gap-3 text-[13px] text-muted">
                <button
                  className="inline-flex items-center gap-1 hover:text-fg num"
                  onClick={() => {
                    navigator.clipboard?.writeText(s.wallet!.address).catch(() => {});
                    s.toast({ title: "Address copied", tone: "info" });
                  }}
                >
                  {s.wallet.address.slice(0, 14)}… <Copy className="w-3 h-3" />
                </button>
                <span>via {s.wallet.provider}</span>
                {!s.wallet.signedIn && (
                  <button className="text-brand" onClick={() => s.signIn()} title="Your watchlist, likes and profile then follow your wallet to any device">
                    Sign in
                  </button>
                )}
                <Link href="/settings" className="text-brand">Edit profile</Link>
                {s.verified ? (
                  <span className="inline-flex items-center gap-1 text-mint"><ShieldCheck className="w-3.5 h-3.5" /> Verified investor</span>
                ) : (
                  <button className="inline-flex items-center gap-1 text-brand" onClick={() => s.setKycOpen(true)}><ShieldCheck className="w-3.5 h-3.5" /> Verify for real estate</button>
                )}
              </div>
            </div>
          </div>
          <div className="panel p-5 grid grid-cols-2 sm:grid-cols-4 gap-6">
            <Stat label="Balance"><Tez v={s.wallet.balance} /></Stat>
            <Stat label="Portfolio (floor)"><Tez v={value} /> <span className="text-[12px] text-dim num"><Usd v={value} /></span></Stat>
            <Stat label="Est. rent per year"><span className="text-mint num">{fmtUsd(annualIncomeUsd, false)}</span></Stat>
            <Stat label="Items"><span className="num">{owned.length}</span></Stat>
          </div>
        </div>

        <div className="mt-10 flex gap-6 border-b border-line overflow-x-auto no-scrollbar">
          {(Object.keys(counts) as Tab[]).map((t) => (
            <button key={t} className="tab capitalize shrink-0" data-on={tab === t} onClick={() => setTab(t)}>
              {t} <span className="num text-dim ml-1">{counts[t]}</span>
            </button>
          ))}
        </div>

        <div className="pt-6">
          {tab === "collected" &&
            (owned.length === 0 && (held.loading || demo.loading) ? (
              <CardSkeletons n={5} className={grid} />
            ) : owned.length === 0 ? (
              <Empty title="Nothing collected yet" body="Items you buy show up here, and property lots show their projected rent." action={<Link href="/explore?view=items" className="btn btn-primary">Browse items</Link>} />
            ) : (
              <>
                {demo.items.length > 0 && <p className="text-[13px] text-muted mb-4">{demo.items.length} of these {demo.items.length === 1 ? "is a demo purchase, kept" : "are demo purchases, kept"} only in this browser.</p>}
                <div className={grid}>
                  {owned.map((it) => <ItemCard key={it.key} item={it} />)}
                </div>
              </>
            ))}
          {tab === "portfolio" && <Portfolio address={s.wallet.address} demo={demo.items.length} />}
          {tab === "created" &&
            (counts.created === 0 ? (
              <Empty title="You haven't created anything yet" action={<Link href="/create" className="btn btn-primary">Open Studio</Link>} />
            ) : (
              <div className={grid}>
                {created.map((it) => <ItemCard key={it.key} item={it} />)}
                {s.minted.map((m, i) => (
                  <div key={i} className="panel overflow-hidden">
                    <div className="aspect-square"><Artwork style={STYLE[m.kind] ?? "strata"} seed={m.seed} palette={PAL} className="w-full h-full" /></div>
                    <div className="p-3.5">
                      <div className="text-[12px] text-muted capitalize">Draft · {m.kind}</div>
                      <div className="font-semibold truncate">{m.name}</div>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          {tab === "offers" &&
            (counts.offers === 0 ? (
              <Empty title="No offers" body="Offers you make, and offers on items you hold, show up here." />
            ) : (
              <div className="space-y-8">
                <OfferList title="On your items" rows={received} action="accept" />
                <OfferList title="Made by you" rows={made} action="withdraw" />
                <OfferList
                  title="Demo offers, in this browser only"
                  rows={s.offers.map((o, i) => ({ marketplace: "demo", id: i, kind: "item", criteria: null, bidder: s.wallet!.address, price: o.amount, expiresAt: null, slug: o.key.split(":")[0], itemKey: o.key }))}
                />
              </div>
            ))}
          {tab === "favorites" &&
            (s.liked.length === 0 ? (
              <Empty title="No favorites yet" body="Tap the heart on any item to save it here." />
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">
                {liked.items.map((it) => <ItemCard key={it.key} item={it} />)}
              </div>
            ))}
          {tab === "watchlist" &&
            (s.watch.length === 0 ? (
              <Empty title="Your watchlist is empty" body="Star collections on Explore to track their floor and volume." action={<Link href="/explore" className="btn btn-primary">Explore collections</Link>} />
            ) : (
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {collections.filter((c) => s.watch.includes(c.slug)).map((c) => <CollectionCard key={c.slug} c={c} />)}
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}

