"use client";

// Items in games, sets to complete, quests and badges.

import Link from "next/link";
import { Award, BookOpen, Check, Gamepad2, Layers, Loader2, ShoppingCart } from "lucide-react";
import { useState } from "react";
import Artwork from "@/components/Artwork";
import { Empty, Stat, Tez } from "@/components/ui";
import { api, type ArticleCard, type Badge, type ItemSet, type Quest, type Usage } from "@/lib/api";
import { useCatalog, useItems } from "@/lib/catalog";
import { useStore } from "@/lib/store";
import { invalidate, useApi } from "@/lib/use-api";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** What games reported about one item. */
export function UsagePanel({ slug, id }: { slug: string; id: number }) {
  const u = useApi<Usage>(`/v1/items/${slug}/${id}/usage`, { every: 60_000 }).data;
  if (!u) return null;
  return (
    <div className="mt-4 panel p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="label">In play</div>
        {u.equippedBy > 0 && <span className="inline-flex items-center gap-1.5 text-[13px] text-mint"><Gamepad2 className="w-4 h-4" /> Equipped{u.equippedBy > 1 ? ` by ${u.equippedBy} players` : " now"}</span>}
      </div>
      {!u.matches ? <p className="mt-2 text-sm text-muted">No match with this item was reported yet.</p> : (
        <>
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-4">
            <Stat label="Matches"><span className="num">{u.matches.toLocaleString("en-US")}</span></Stat>
            <Stat label="Won"><span className="num">{u.winPct}%</span></Stat>
            <Stat label="Players"><span className="num">{u.players}</span></Stat>
            <Stat label="Last 30 days"><span className="num">{u.last30Days}</span></Stat>
          </div>
          <p className="mt-4 text-[13px] text-muted">{u.games.map((g) => `${g.game}: ${g.matches}`).join(" · ")}{u.lastPlayed && ` · last played ${day(u.lastPlayed)}`}</p>
        </>
      )}
      <p className="mt-3 text-[12px] text-dim">{u.demo ? "Demo figures." : "Reported by the game. A match counts only while the player holds the item."}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ Sets */

export function SetCard({ s }: { s: ItemSet }) {
  const store = useStore();
  const { bySlug } = useCatalog();
  const c = bySlug.get(s.collection);
  const { items } = useItems(s.pieces.flatMap((p) => p.held ?? p.cheapest?.key ?? []));
  if (!c) return null;
  const gaps = s.pieces.filter((p) => !p.held && p.cheapest).map((p) => p.cheapest!.key);
  const notInCart = gaps.filter((k) => !store.cart.includes(k));
  const over = s.endsAt != null && Date.parse(s.endsAt) < Date.now();
  const fill = () => {
    notInCart.forEach(store.toggleCart);
    store.setCartOpen(true);
  };
  return (
    <section className="panel p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-semibold text-xl">{s.name}</h2>
          <p className="text-sm text-muted mt-1">{s.blurb} From <Link href={`/collection/${c.slug}`} className="text-brand">{c.name}</Link>.{s.endsAt && ` ${over ? "Ended" : "Ends"} ${day(s.endsAt)}.`}</p>
        </div>
        <div className="text-right">
          <div className="text-sm"><b className="num">{s.held}</b> <span className="text-muted">of {s.pieces.length} held</span></div>
          <div className="mt-1.5 w-40 h-1.5 rounded-full bg-card-2 overflow-hidden"><div className="h-full bg-mint" style={{ width: `${(s.held / s.pieces.length) * 100}%` }} /></div>
        </div>
      </div>
      <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {s.pieces.map((p) => {
          const key = p.held ?? p.cheapest?.key;
          const it = items.find((x) => x.key === key);
          const inner = (
            <>
              <span className={`relative block aspect-square rounded-xl overflow-hidden bg-card-2 ${p.held ? "ring-2 ring-mint" : ""}`}>
                {it && <Artwork w={180} style={c.style} seed={it.seed} photo={it.photo} palette={c.palette} hint={it.traits[0]?.value} className={`w-full h-full ${p.held ? "" : "opacity-55"}`} />}
                {p.held && <span className="absolute top-2 right-2 w-6 h-6 rounded-full bg-mint text-bg grid place-items-center"><Check className="w-4 h-4" aria-label="You hold it" /></span>}
              </span>
              <span className="block mt-2 text-sm font-medium truncate">{p.name}</span>
              <span className="block text-[13px] text-muted">{p.held ? "You hold it" : p.cheapest ? <>from <Tez v={p.cheapest.price} className="text-fg" /></> : p.supply ? "Not for sale" : "Does not exist yet"}</span>
            </>
          );
          return key ? <Link key={p.name} href={`/item/${key.replace(":", "/")}`} className="block">{inner}</Link> : <div key={p.name}>{inner}</div>;
        })}
      </div>
      {s.held === s.pieces.length ? <p className="mt-5 text-sm text-mint">You hold the whole set.</p> : gaps.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center gap-4">
          <button className="btn btn-primary" onClick={fill}><ShoppingCart className="w-4 h-4" /> {notInCart.length ? `Add ${notInCart.length === 1 ? "the missing piece" : `${notInCart.length} missing pieces`} to the cart` : "Open the cart"}</button>
          <span className="text-sm text-muted">{s.toComplete != null ? <>The rest costs <Tez v={s.toComplete} className="text-fg" /> now</> : "Some pieces are not for sale now"}</span>
        </div>
      )}
    </section>
  );
}

export function SetsView() {
  const store = useStore();
  const who = store.wallet ? `?address=${store.wallet.address}` : "";
  const { data } = useApi<{ sets: ItemSet[] }>(store.hydrated ? `/v1/sets${who}` : null, { every: 60_000 });
  return (
    <div className="mx-auto max-w-[1200px] px-4 sm:px-6 pt-10">
      <div className="label mb-2">Games</div>
      <h1 className="display text-4xl sm:text-5xl font-bold">Sets</h1>
      <p className="text-muted mt-2 max-w-2xl text-sm">Items that belong together, what you hold of them, and the cheapest offer for each gap.{!store.wallet && " Connect your wallet to see your pieces."}</p>
      <div className="mt-8 space-y-4">
        {!data ? <div className="panel h-64 animate-pulse" /> : data.sets.length ? data.sets.map((s) => <SetCard key={s.slug} s={s} />) : <Empty title="No sets yet" />}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Quests */

const SOURCE: Record<string, string> = { chain: "Read from Tezos", game: "Reported by the game", terracity: "Reported by TERRACITY", "liquen-arena": "Reported by Liquen Arena" };

export function QuestsView() {
  const store = useStore();
  const who = store.wallet ? `?address=${store.wallet.address}` : "";
  const { data } = useApi<{ quests: Quest[] }>(store.hydrated ? `/v1/quests${who}` : null, { every: 30_000 });
  return (
    <div className="mx-auto max-w-[1200px] px-4 sm:px-6 pt-10">
      <div className="label mb-2">Terraloom ecosystem</div>
      <h1 className="display text-4xl sm:text-5xl font-bold">Quests</h1>
      <p className="text-muted mt-2 max-w-2xl text-sm">Things to do on Terrastra, TERRACITY and Liquen Arena. Each quest gives a badge for your profile. Badges have no cash value. Demo items do not count.</p>
      <div className="mt-8 grid md:grid-cols-2 gap-4">
        {!data ? <div className="panel h-64 animate-pulse" /> : data.quests.map((q) => <QuestCard key={q.slug} q={q} />)}
      </div>
      {data && !data.quests.length && <Empty title="No quests right now" />}
    </div>
  );
}

function QuestCard({ q }: { q: Quest }) {
  const store = useStore();
  const [busy, setBusy] = useState(false);
  const claim = async () => {
    setBusy(true);
    try {
      const { badge } = await api.questClaim(q.slug);
      store.toast({ title: `New badge: ${badge}`, tone: "ok" });
      invalidate("/v1/quests");
      invalidate("/v1/accounts");
    } catch (err) {
      store.toast({ title: "Not given", body: err instanceof Error ? err.message : undefined, tone: "warn" });
    }
    setBusy(false);
  };
  return (
    <section className="panel p-5 flex flex-col">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-semibold text-lg">{q.name}</h2>
          <p className="text-sm text-muted mt-1">{q.blurb}{q.endsAt && ` Ends ${day(q.endsAt)}.`}</p>
        </div>
        <span className={`shrink-0 inline-flex items-center gap-1.5 rounded-full px-3 h-8 text-[13px] font-medium ${q.awardedAt ? "bg-mint/15 text-mint" : "bg-card-2 text-muted"}`}><Award className="w-4 h-4" /> {q.badge}</span>
      </div>
      <ul className="mt-4 space-y-3 flex-1">
        {q.steps.map((s) => {
          const done = s.done >= s.count;
          return (
            <li key={s.label} className="flex items-start gap-3 text-sm">
              <span className={`mt-0.5 w-5 h-5 rounded-full grid place-items-center shrink-0 ${done ? "bg-mint text-bg" : "border border-line-2"}`}>{done && <Check className="w-3.5 h-3.5" />}</span>
              <span className="flex-1">
                {s.set ? <Link href="/sets" className="hover:text-brand">{s.label}</Link> : s.label}
                <span className="block text-[12px] text-dim">{SOURCE[s.source] ?? `Reported by ${s.source}`}</span>
              </span>
              <span className="num text-muted">{s.done} / {s.count}</span>
            </li>
          );
        })}
      </ul>
      <div className="mt-5">
        {q.awardedAt ? <span className="text-sm text-mint">Yours since {day(q.awardedAt)}</span> : (
          <button className="btn btn-primary" disabled={busy || (!!store.wallet && !q.complete)} onClick={() => store.requireSignIn(claim)}>
            {busy && <Loader2 className="w-4 h-4 spin" />} {!store.wallet ? "Connect to see your progress" : q.complete ? "Get the badge" : "Not finished yet"}
          </button>
        )}
      </div>
    </section>
  );
}

export function Badges({ address }: { address: string }) {
  const badges = useApi<{ badges: Badge[] }>(`/v1/accounts/${address}/badges`).data?.badges ?? [];
  if (!badges.length) return null;
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {badges.map((b) => <Link key={b.quest} href="/quests" title={`${b.name}, ${day(b.at)}`} className="inline-flex items-center gap-1.5 rounded-full bg-mint/12 text-mint px-3 h-8 text-[13px] font-medium"><Award className="w-4 h-4" /> {b.badge}</Link>)}
    </div>
  );
}

/** Links from a collection to its sets and to articles about it. */
export function Related({ slug, game }: { slug: string; game: boolean }) {
  const sets = useApi<{ sets: ItemSet[] }>(game ? `/v1/sets?collection=${slug}` : null).data?.sets ?? [];
  const articles = useApi<{ articles: ArticleCard[] }>(`/v1/articles?collection=${slug}&limit=3`).data?.articles ?? [];
  if (!sets.length && !articles.length) return null;
  return (
    <div className="mt-6 flex flex-wrap gap-2">
      {sets.map((s) => <Link key={s.slug} href="/sets" className="chip"><Layers className="w-3.5 h-3.5" /> Set: {s.name}</Link>)}
      {articles.map((a) => <Link key={a.slug} href={`/journal/${a.slug}`} className="chip"><BookOpen className="w-3.5 h-3.5" /> {a.title}</Link>)}
    </div>
  );
}
