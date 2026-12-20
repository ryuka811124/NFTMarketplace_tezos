"use client";

import { useState } from "react";
import { Bell, BellRing, CalendarPlus, Check, Loader2, Minus, Plus, ShieldCheck, Timer } from "lucide-react";
import Artwork from "@/components/Artwork";
import { CatBadge, Countdown, Empty, Tez, Usd } from "@/components/ui";
import { fmtNum, type Drop } from "@/lib/data";
import { useApi } from "@/lib/use-api";
import { api, type Alert } from "@/lib/api";
import { API_URL } from "@/lib/chain";
import { mintDrop } from "@/lib/calls";
import { getPermit } from "@/lib/permit";
import { useStore } from "@/lib/store";
import { useTx } from "@/lib/use-tx";

const hintFor = (d: Drop) => (d.style === "dice" ? "Ember" : d.style === "chess" ? "Queen" : undefined);

export default function DropsView({ initial }: { initial: { drops: Drop[] } | null }) {
  const { data, loading } = useApi<{ drops: Drop[] }>("/v1/drops", { initial, every: 20_000 });
  const drops = data?.drops ?? [];
  const live = drops.filter((d) => d.startsInSec <= 0);
  const soon = drops.filter((d) => d.startsInSec > 0);
  const [featured, ...restLive] = live;
  return (
    <div className="mx-auto max-w-[1480px] px-4 sm:px-6 pt-10">
      <div className="label mb-2">Launchpad</div>
      <h1 className="display text-4xl sm:text-5xl font-bold">Drops</h1>
      <p className="text-muted mt-2 max-w-2xl text-sm">Primary mints from verified creators, game studios and property issuers. Every drop has a fixed supply and a per-wallet limit, and royalties are enforced from the first sale.</p>
      <a href={`${API_URL}/v1/drops.ics`} className="btn btn-ghost h-9 text-[13px] mt-4"><CalendarPlus className="w-4 h-4" /> Add the calendar of drops</a>

      {featured && <FeaturedDrop key={featured.slug + featured.name} d={featured} />}
      {!drops.length && !loading && <div className="mt-8"><Empty title="No drops scheduled" body="New drops appear here as soon as a creator sets one up." /></div>}

      {restLive.length > 0 && (
        <>
          <h2 className="display text-2xl font-bold mt-14 mb-5 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-mint live-dot" /> Minting now
          </h2>
          <div className="grid md:grid-cols-2 gap-4">{restLive.map((d) => <FeaturedDrop key={d.slug + d.name} d={d} compact />)}</div>
        </>
      )}

      {soon.length > 0 && <h2 className="display text-2xl font-bold mt-14 mb-5">Upcoming</h2>}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {soon.map((d) => <UpcomingCard key={d.slug + d.name} d={d} />)}
      </div>
    </div>
  );
}

function FeaturedDrop({ d, compact = false }: { d: Drop; compact?: boolean }) {
  const store = useStore();
  const [qty, setQty] = useState(1);
  const [extra, setExtra] = useState(0); // minted in demo mode, in this browser
  const [waiting, setWaiting] = useState(false);
  const [checking, setChecking] = useState(false);
  const tx = useTx();
  const busy = waiting || checking || tx.busy;
  const minted = Math.min(d.supply, d.minted + extra);
  const pct = (minted / d.supply) * 100;
  const estate = d.category === "estate";
  const mintReal = async (sale: NonNullable<Drop["sale"]>) => {
    let permit = null;
    if (sale.guarded) {
      setChecking(true);
      try {
        permit = await getPermit(d.slug);
      } catch (err) {
        return store.toast({ title: "Not minted", body: err instanceof Error ? err.message : undefined, tone: "warn" });
      } finally {
        setChecking(false);
      }
    }
    await tx.run(`Minted ${qty} × ${d.name}`, mintDrop(sale.contract, { dropId: sale.dropId, amount: qty, price: d.price, permit }));
  };
  const mint = () => {
    if (d.sale) return void mintReal(d.sale);
    if (estate && !store.verified) {
      store.setKycOpen(true);
      return;
    }
    setWaiting(true);
    setTimeout(() => {
      setWaiting(false);
      setExtra((m) => m + qty);
      store.toast({ title: `Minted ${qty} × ${d.name}`, body: "Demo mint: nothing was sent to Tezos.", tone: "ok" });
    }, 700);
  };
  return (
    <div className={`${compact ? "" : "mt-8"} panel overflow-hidden grid ${compact ? "sm:grid-cols-[200px_1fr]" : "lg:grid-cols-[1.1fr_1fr]"}`}>
      <div className={`relative ${compact ? "aspect-square sm:aspect-auto" : "aspect-[4/3] lg:aspect-auto lg:min-h-[480px]"}`}>
        <Artwork style={d.style} seed={d.name.length * 7919} photo={d.photo} palette={d.palette} hint={hintFor(d)} className="absolute inset-0 w-full h-full" />
      </div>
      <div className={compact ? "p-5" : "p-6 sm:p-10 flex flex-col"}>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-mint/15 text-mint px-2.5 h-6 text-[12px] font-semibold">
            <span className="w-1.5 h-1.5 rounded-full bg-mint live-dot" /> Live
          </span>
          <CatBadge cat={d.category} />
        </div>
        <h2 className={`display font-bold mt-3 ${compact ? "text-2xl" : "text-4xl sm:text-5xl"}`}>{d.name}</h2>
        <div className="text-sm text-muted mt-1">by {d.creator}</div>
        {!compact && <p className="text-muted mt-4 leading-relaxed">{d.blurb}</p>}

        <div className={compact ? "mt-4" : "mt-8"}>
          <div className="flex justify-between text-sm mb-2">
            <span className="text-muted">Minted</span>
            <span className="num">
              {fmtNum(minted)} / {fmtNum(d.supply)} <span className="text-dim">({pct.toFixed(0)}%)</span>
            </span>
          </div>
          <div className="h-2 rounded-full bg-card-2 overflow-hidden">
            <div className="h-full rounded-full bg-gradient-to-r from-brand to-sand transition-all duration-700" style={{ width: `${pct}%` }} />
          </div>
        </div>

        <div className={`${compact ? "mt-4" : "mt-auto pt-8"}`}>
          <div className="flex items-end justify-between gap-4">
            <div>
              <div className="label">Price</div>
              <Tez v={d.price * qty} compact={false} className="text-3xl font-semibold mt-1" />
              <div className="text-[12px] text-dim num"><Usd v={d.price * qty} compact={false} /></div>
            </div>
            <div className="flex items-center rounded-full border border-line-2 h-11">
              <button className="w-11 h-11 grid place-items-center text-muted hover:text-fg disabled:opacity-30" onClick={() => setQty(Math.max(1, qty - 1))} disabled={qty <= 1} aria-label="Fewer">
                <Minus className="w-4 h-4" />
              </button>
              <span className="num w-8 text-center font-semibold">{qty}</span>
              <button className="w-11 h-11 grid place-items-center text-muted hover:text-fg disabled:opacity-30" onClick={() => setQty(Math.min(d.perWallet, qty + 1))} disabled={qty >= d.perWallet} aria-label="More">
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>
          <button className="btn btn-primary w-full h-12 mt-4 text-[15px]" disabled={busy || minted >= d.supply} onClick={() => (d.sale?.guarded ? store.requireSignIn(mint) : store.requireWallet(mint))}>
            {busy ? (
              <>
                <Loader2 className="w-4 h-4 spin" /> {checking ? "Checking that you are not a bot…" : (tx.label ?? "Minting…")}
              </>
            ) : minted >= d.supply ? (
              "Sold out"
            ) : estate && !d.sale && store.wallet && !store.verified ? (
              <>
                <ShieldCheck className="w-4 h-4" /> Verify to subscribe
              </>
            ) : (
              `${d.sale ? "Mint" : "Demo mint"} ${qty}`
            )}
          </button>
          <div className="mt-2 text-[12px] text-dim text-center">Limit {d.perWallet} per wallet{estate ? " · verified investors only" : ""}{d.sale?.guarded ? " · protected against bots" : ""}</div>
        </div>
      </div>
    </div>
  );
}

function UpcomingCard({ d }: { d: Drop }) {
  const store = useStore();
  const list = useApi<{ alerts: Alert[] }>(store.wallet?.signedIn ? "/v1/me/alerts" : null);
  const set = list.data?.alerts.find((a) => a.kind === "drop" && a.slug === d.slug && a.active);
  const notify = !!set;
  const toggle = async () => {
    try {
      if (set) await api.alertRemove(set.id);
      else {
        await api.alertAdd({ kind: "drop", slug: d.slug });
        store.toast({ title: "Reminder set", body: `You will hear 15 minutes before ${d.name} starts.`, tone: "ok" });
      }
      list.refresh();
    } catch (err) {
      store.toast({ title: "Reminder not changed", body: err instanceof Error ? err.message : undefined, tone: "warn" });
    }
  };
  return (
    <div className="group panel overflow-hidden">
      <div className="relative aspect-[5/4] overflow-hidden">
        <Artwork style={d.style} seed={d.name.length * 7919} photo={d.photo} palette={d.palette} hint={hintFor(d)} className="w-full h-full group-hover:scale-[1.04] transition-transform duration-700" />
        <div className="absolute inset-x-3 bottom-3 rounded-2xl bg-black/60 backdrop-blur-md text-white p-3 flex items-center justify-between">
          <span className="text-[12px] text-white/70 inline-flex items-center gap-1.5">
            <Timer className="w-3.5 h-3.5" /> Starts in
          </span>
          <Countdown sec={d.startsInSec} className="text-lg font-semibold" />
        </div>
      </div>
      <div className="p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="font-semibold text-lg truncate">{d.name}</div>
          <CatBadge cat={d.category} />
        </div>
        <div className="text-[13px] text-dim">by {d.creator}</div>
        <p className="text-sm text-muted mt-3 line-clamp-2">{d.blurb}</p>
        <div className="mt-4 flex items-center justify-between">
          <div className="text-sm">
            <Tez v={d.price} className="font-semibold" /> <span className="text-dim">· {fmtNum(d.supply)} items</span>
          </div>
          <button
            className={`btn h-9 ${notify ? "btn-soft" : "btn-ghost"}`}
            onClick={() => store.requireSignIn(toggle)}
          >
            {notify ? <BellRing className="w-4 h-4 text-brand" /> : <Bell className="w-4 h-4" />}
            {notify ? "Reminder on" : "Remind me"}
            {notify && <Check className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
}
