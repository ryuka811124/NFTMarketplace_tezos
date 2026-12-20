"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { Bell, Building2, ChevronDown, Copy, Gamepad2, Globe, LayoutGrid, Rows3, Search, ShieldCheck, ShoppingCart, Star, Zap } from "lucide-react";
import Artwork from "@/components/Artwork";
import CollectionLogo from "@/components/CollectionLogo";
import { ItemCard } from "@/components/Cards";
import { ReportButton, VerifyButton } from "@/components/Trust";
import AlertModal from "@/components/AlertModal";
import { Related } from "@/components/Play";
import PropertyView from "@/components/PropertyView";
import ActivityTable from "@/components/ActivityTable";
import { OfferModal } from "@/components/TradeModals";
import { Columns, SaleScatter, type Sale } from "@/components/charts";
import { AreaChart, Avatar, CardSkeletons, CatBadge, Empty, Stat, Tez, Verified } from "@/components/ui";
import type { DayStats, HolderStats, Page } from "@/lib/api";
import { useCatalog, useCollection } from "@/lib/catalog";
import { fmtNum, fmtUsd, shortAddr, type Collection } from "@/lib/data";
import { isMine, useStore } from "@/lib/store";
import { useApi } from "@/lib/use-api";
import { useItemPages } from "@/lib/use-pages";

interface TraitStat {
  type: string;
  value: string;
  count: number;
  listed: number;
  floor: number | null;
}

type Tab = "items" | "property" | "activity" | "analytics" | "about";

export default function CollectionView({ initial }: { initial: Collection }) {
  // The provider's copy is refreshed every minute; the server's is the start.
  const c = useCollection(initial.slug) ?? initial;
  const store = useStore();
  // ?tab=property, from a link on an item page.
  const [tab, setTab] = useState<Tab>(useSearchParams().get("tab") === "property" && initial.estate ? "property" : "items");
  const [alertOpen, setAlertOpen] = useState(false);
  const [offerOpen, setOfferOpen] = useState(false);
  const cheapest = useApi<Page>(`/v1/collections/${c.slug}/items?status=listed&sort=low&limit=20`).data?.items.map(store.view).find((x) => x.price != null && !isMine(store, x));
  const watched = store.watch.includes(c.slug);

  return (
    <div>
      {/* banner */}
      <div className="relative h-56 sm:h-72 overflow-hidden">
        <Artwork w={800} style={c.style} seed={c.slug.length * 131 + 9} photo={c.cover} palette={c.palette} className="absolute inset-0 w-full h-full" />
        <div className="absolute inset-0 bg-gradient-to-t from-bg via-bg/40 to-transparent" />
      </div>
      <div className="mx-auto max-w-[1480px] px-4 sm:px-6 -mt-24 relative">
        <div className="flex flex-col lg:flex-row lg:items-end gap-6 justify-between">
          <div className="flex items-end gap-5">
            <div className="w-28 h-28 sm:w-32 sm:h-32 rounded-3xl overflow-hidden ring-4 ring-bg shadow-2xl shrink-0">
              <CollectionLogo c={c} className="w-full h-full" />
            </div>
            <div className="pb-1 min-w-0">
              <div className="flex items-center gap-2 mb-2">
                <CatBadge cat={c.category} />
                {c.badge === "new" && <span className="rounded-full bg-brand text-brand-ink text-[11px] font-bold px-2 h-6 grid place-items-center">NEW</span>}
              </div>
              <h1 className="display text-3xl sm:text-5xl font-bold flex items-center gap-2">
                {c.name} {c.verified && <Verified className="w-7 h-7" />}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted">
                <span className="inline-flex items-center gap-1.5">
                  <Avatar addr={c.creatorAddr} size={18} /> by <span className="text-fg font-medium">{c.creator}</span>
                </span>
                <button
                  className="inline-flex items-center gap-1 num hover:text-fg"
                  onClick={() => {
                    navigator.clipboard?.writeText(c.contract).catch(() => {});
                    store.toast({ title: "Contract address copied", body: c.contract, tone: "info" });
                  }}
                >
                  {shortAddr(c.contract)} <Copy className="w-3 h-3" />
                </button>
                <span>FA2 · Tezos</span>
                <span>Royalty {c.royalty}%</span>
                <ReportButton target={{ slug: c.slug }} name={c.name} />
                {!c.verified && store.wallet?.address === c.creatorAddr && <VerifyButton slug={c.slug} name={c.name} />}
              </div>
            </div>
          </div>
          <div className="flex gap-2">
            <button onClick={() => store.toggleWatch(c.slug)} className="btn btn-ghost">
              <Star className={`w-4 h-4 ${watched ? "fill-sand text-sand" : ""}`} /> {watched ? "Watching" : "Watch"}
            </button>
            <button onClick={() => store.requireSignIn(() => setAlertOpen(true))} className="btn btn-ghost">
              <Bell className="w-4 h-4" /> Alert
            </button>
            <button
              className="btn btn-primary"
              disabled={!cheapest}
              onClick={() => store.requireWallet(() => cheapest && store.startCheckout([cheapest.key]))}
            >
              <Zap className="w-4 h-4" /> Buy floor
            </button>
            <button className="btn btn-ghost" onClick={() => store.requireWallet(() => setOfferOpen(true))}>
              Collection offer
            </button>
          </div>
          <OfferModal open={offerOpen} onClose={() => setOfferOpen(false)} c={c} />
          <AlertModal open={alertOpen} onClose={() => setAlertOpen(false)} c={c} />
        </div>

        {/* stats band */}
        <div className="mt-8 panel p-5 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-5">
          <Stat label="Floor"><Tez v={c.floor} /></Stat>
          <Stat label="Top offer"><Tez v={c.topOffer} /></Stat>
          <Stat label="24h volume"><Tez v={c.vol1d} /></Stat>
          <Stat label="Total volume"><Tez v={c.volTotal} /></Stat>
          <Stat label="Items"><span className="num">{fmtNum(c.supply)}</span></Stat>
          <Stat label="Owners"><span className="num">{fmtNum(c.owners)}</span> <span className="text-dim text-[12px] num">{Math.round((c.owners / Math.max(c.supply, 1)) * 100)}%</span></Stat>
          <Stat label="Listed"><span className="num">{c.listedPct}%</span></Stat>
          <Stat label="24h sales"><span className="num">{c.sales1d}</span></Stat>
        </div>

        {c.estate && <EstatePanel c={c} />}
        {c.game && (
          <div className="mt-4 panel p-5 flex flex-col sm:flex-row sm:items-center gap-4" style={{ borderColor: "color-mix(in oklab, var(--violet) 35%, transparent)" }}>
            <span className="w-11 h-11 rounded-2xl bg-violet/15 text-violet grid place-items-center shrink-0">
              <Gamepad2 className="w-5 h-5" />
            </span>
            <div className="flex-1">
              <div className="font-semibold">Playable in Liquen Arena · {c.game.game}</div>
              <div className="text-sm text-muted">{c.game.utility}</div>
            </div>
          </div>
        )}

        <div className="mt-8 flex gap-6 border-b border-line overflow-x-auto no-scrollbar">
          {(["items", ...(c.estate ? ["property"] : []), "activity", "analytics", "about"] as Tab[]).map((t) => (
            <button key={t} className="tab capitalize shrink-0" data-on={tab === t} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>

        {tab === "items" && <Related slug={c.slug} game={!!c.game} />}
        {tab === "items" && <Items c={c} />}
        {tab === "property" && <PropertyView c={c} />}
        {tab === "activity" && <ActivityTable slug={c.slug} />}
        {tab === "analytics" && <Analytics c={c} />}
        {tab === "about" && <About c={c} />}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ estate panel */
function EstatePanel({ c }: { c: Collection }) {
  const e = c.estate!;
  return (
    <div className="mt-4 grid lg:grid-cols-[1.4fr_1fr] gap-4">
      <div className="panel p-5" style={{ borderColor: "color-mix(in oklab, var(--sand) 35%, transparent)" }}>
        <div className="flex items-center gap-2 text-sand text-sm font-semibold">
          <Building2 className="w-4 h-4" /> Property interest · {e.type}
        </div>
        <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-5">
          <Stat label="Value at issue">{fmtUsd(e.valuationUsd)}</Stat>
          <Stat label="Target yield"><span className="text-mint">{e.targetYield}%</span></Stat>
          <Stat label="Issue price">${e.unitPriceUsd}</Stat>
          <Stat label="Location">{e.location}</Stat>
          <Stat label="Minimum">{fmtUsd(e.minInvestUsd)}</Stat>
          <Stat label="Distributions"><span className="text-[13px]">{e.distributions}</span></Stat>
          <Stat label="Total units"><span className="num">{fmtNum(e.totalUnits)}</span></Stat>
        </div>
        <div className="mt-5">
          <div className="flex justify-between text-[12px] text-dim mb-1.5">
            <span>Subscribed</span>
            <span className="num">{e.fundedPct}% of {fmtUsd(e.valuationUsd)}</span>
          </div>
          <div className="h-2 rounded-full bg-card-2 overflow-hidden">
            <div className="h-full rounded-full bg-sand" style={{ width: `${e.fundedPct}%` }} />
          </div>
        </div>
      </div>
      <div className="panel p-5">
        <div className="flex items-center gap-2 text-mint text-sm font-semibold">
          <ShieldCheck className="w-4 h-4" /> Compliance and structure
        </div>
        <ul className="mt-3 space-y-2.5 text-sm">
          {[
            ["Issuer", e.spv],
            ["Token", "FA2 membership interest"],
            ["Transfer rule", "Only verified (KYC) addresses can hold"],
            ["Settlement", "Final in ~15 seconds on Tezos"],
          ].map(([k, v]) => (
            <li key={k} className="flex justify-between gap-4">
              <span className="text-muted">{k}</span>
              <span className="text-right">{v}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ items */
function Items({ c }: { c: Collection }) {
  const store = useStore();
  const [q, setQ] = useState("");
  const [buyNow, setBuyNow] = useState(false);
  const [sort, setSort] = useState("low");
  const [dense, setDense] = useState(false);
  // ?trait=Type:Value, from a trait link on an item page.
  const linked = useSearchParams().get("trait");
  const [traits, setTraits] = useState<Record<string, string[]>>(() => {
    const i = linked?.indexOf(":") ?? -1;
    return i > 0 ? { [linked!.slice(0, i)]: [linked!.slice(i + 1)] } : {};
  });
  const [sweep, setSweep] = useState(0);
  const [offerOpen, setOfferOpen] = useState(false);

  const facets = useApi<{ traits: TraitStat[] }>(`/v1/collections/${c.slug}/traits`, { ttl: 60_000 }).data?.traits;
  const byType = useMemo(() => {
    const m = new Map<string, { value: string; count: number; floor: number | null }[]>();
    for (const t of facets ?? []) m.set(t.type, [...(m.get(t.type) ?? []), t]);
    return [...m];
  }, [facets]);
  const [openT, setOpenT] = useState<string | null | undefined>(linked?.split(":")[0]);
  const opened = openT === undefined ? byType[0]?.[0] : openT;

  const filter = useMemo(() => {
    const p = new URLSearchParams();
    if (q.trim()) p.set("q", q.trim());
    for (const [type, vals] of Object.entries(traits)) for (const v of vals) p.append("trait", `${type}:${v}`);
    return p.toString();
  }, [q, traits]);
  const path = `/v1/collections/${c.slug}/items?limit=48&sort=${sort}&status=${buyNow ? "listed" : "all"}&${filter}`;
  const pages = useItemPages(path);
  const items = pages.items.map(store.view).filter((x) => !buyNow || x.price != null);

  const cheapest = useApi<Page>(`/v1/collections/${c.slug}/items?limit=40&sort=low&status=listed&${filter}`).data?.items ?? [];
  const sweepable = cheapest.map(store.view).filter((x) => x.price != null && !isMine(store, x)).slice(0, 20);
  const sweepSel = sweepable.slice(0, sweep);
  const sweepTotal = sweepSel.reduce((a, x) => a + x.price!, 0);
  const activeCount = Object.values(traits).flat().length;

  return (
    <div className="pt-5 grid lg:grid-cols-[250px_1fr] gap-6">
      <aside className="space-y-5 lg:sticky lg:top-24 self-start">
        <div>
          <div className="label mb-2">Status</div>
          <div className="flex gap-2">
            <button className="chip" data-on={!buyNow} onClick={() => setBuyNow(false)}>All</button>
            <button className="chip" data-on={buyNow} onClick={() => setBuyNow(true)}>Buy now</button>
          </div>
        </div>
        <div>
          <div className="flex items-center justify-between mb-2">
            <div className="label">Traits</div>
            {activeCount > 0 && (
              <button onClick={() => setTraits({})} className="text-[12px] text-brand">
                Clear {activeCount}
              </button>
            )}
          </div>
          {activeCount > 0 && (
            <button className="btn btn-soft w-full h-9 text-[13px] mb-3" onClick={() => store.requireWallet(() => setOfferOpen(true))}>
              Offer on any of these {pages.total}
            </button>
          )}
          <OfferModal open={offerOpen} onClose={() => setOfferOpen(false)} c={c} traits={traits} />
          <div className="space-y-1">
            {byType.map(([type, values]) => (
              <div key={type} className="rounded-xl border border-line">
                <button onClick={() => setOpenT(opened === type ? null : type)} className="w-full flex items-center justify-between px-3 h-10 text-sm font-medium">
                  {type}
                  <span className="flex items-center gap-2 text-dim">
                    <span className="num text-[12px]">{values.length}</span>
                    <ChevronDown className={`w-4 h-4 transition-transform ${opened === type ? "rotate-180" : ""}`} />
                  </span>
                </button>
                {opened === type && (
                  <div className="px-2 pb-2 space-y-0.5">
                    {values.map(({ value: v, count, floor }) => {
                      const on = traits[type]?.includes(v) ?? false;
                      return (
                        <label key={v} className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-card cursor-pointer text-sm">
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={() => setTraits((t) => ({ ...t, [type]: on ? (t[type] ?? []).filter((x) => x !== v) : [...(t[type] ?? []), v] }))}
                            className="accent-[var(--brand)]"
                          />
                          <span className="flex-1">{v}</span>
                          {floor != null && <Tez v={floor} className="text-[12px] text-muted" />}
                          <span className="num text-[12px] text-dim w-6 text-right" title="Items with this trait">{count}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </aside>

      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-dim" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or token ID" className="input pl-9 rounded-full" />
          </div>
          <select value={sort} onChange={(e) => setSort(e.target.value)} className="input w-auto rounded-full">
            <option value="low">Price: low to high</option>
            <option value="high">Price: high to low</option>
            <option value="rare">Rarity</option>
            <option value="id">Token ID</option>
          </select>
          <div className="flex rounded-full border border-line p-0.5">
            <button onClick={() => setDense(false)} className={`w-8 h-8 grid place-items-center rounded-full ${!dense ? "bg-card-2" : "text-muted"}`} aria-label="Large grid">
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button onClick={() => setDense(true)} className={`w-8 h-8 grid place-items-center rounded-full ${dense ? "bg-card-2" : "text-muted"}`} aria-label="Dense grid">
              <Rows3 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* sweep bar */}
        <div className="panel p-3 mb-4 flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-2 text-sm font-medium">
            <ShoppingCart className="w-4 h-4 text-brand" /> Sweep
          </span>
          <input type="range" min={0} max={sweepable.length} value={Math.min(sweep, sweepable.length)} onChange={(e) => setSweep(+e.target.value)} className="flex-1 min-w-[140px] accent-[var(--brand)]" />
          <span className="num text-sm w-8 text-center">{sweepSel.length}</span>
          <span className="text-sm text-muted">
            Total <Tez v={+sweepTotal.toFixed(2)} className="text-fg font-medium" />
          </span>
          <button className="btn btn-primary h-9" disabled={sweepSel.length === 0} onClick={() => store.requireWallet(() => store.startCheckout(sweepSel.map((x) => x.key)))}>
            Buy {sweepSel.length || ""} cheapest
          </button>
        </div>

        <div className="text-[13px] text-muted mb-3 num">{pages.total} items</div>
        {pages.first ? (
          <CardSkeletons className="grid gap-3 sm:gap-4 grid-cols-2 md:grid-cols-3 xl:grid-cols-4" />
        ) : pages.error && !items.length ? (
          <Empty title="Items could not load" body="Check your connection and reload the page." />
        ) : items.length === 0 ? (
          <Empty title="No items match these traits" body="Try removing a trait filter." />
        ) : (
          <div className={`grid gap-3 sm:gap-4 ${dense ? "grid-cols-2 sm:grid-cols-4 xl:grid-cols-6" : "grid-cols-2 md:grid-cols-3 xl:grid-cols-4"}`}>
            {items.map((it) => (
              <div key={it.key} className={sweepSel.some((s) => s.key === it.key) ? "ring-2 ring-brand rounded-2xl" : ""}>
                <ItemCard item={it} dense={dense} selectable />
              </div>
            ))}
          </div>
        )}
        {pages.hasMore && (
          <button className="btn btn-soft mt-6 mx-auto block" disabled={pages.busy} onClick={pages.more}>
            {pages.busy ? "Loading…" : "Show more"}
          </button>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- analytics */
function Analytics({ c }: { c: Collection }) {
  const [range, setRange] = useState(30);
  const history = useApi<{ history: DayStats[] }>(`/v1/collections/${c.slug}/history?days=90`, { ttl: 60_000 }).data?.history ?? [];
  const floors = history.slice(-range).filter((d) => d.floor != null);
  const prices = floors.map((d) => d.floor!);
  const days = history.slice(-30);
  const vols = days.map((d) => d.vol);
  const holders = useApi<HolderStats>(`/v1/collections/${c.slug}/holders`, { ttl: 60_000 }).data;
  const sales = useApi<{ sales: Sale[] }>(`/v1/collections/${c.slug}/sales?days=30`, { ttl: 60_000 }).data?.sales;
  const listed = useApi<Page>(`/v1/collections/${c.slug}/items?status=listed&sort=low&limit=200`).data?.items;
  const buckets = useMemo(() => {
    const p = (listed ?? []).map((x) => x.price!);
    const lo = p.length ? Math.min(...p) : 0, hi = p.length ? Math.max(...p) : 0;
    const n = 10;
    const b = Array.from({ length: n }, () => 0);
    p.forEach((v) => b[Math.min(n - 1, Math.floor(((v - lo) / (hi - lo || 1)) * n))]++);
    return { b, lo, hi, n: p.length };
  }, [listed]);
  return (
    <div className="pt-5 grid lg:grid-cols-2 gap-4">
      <div className="panel p-5 lg:col-span-2">
        <div className="flex items-center justify-between">
          <div>
            <div className="label">Floor price</div>
            <Tez v={prices.at(-1)} compact={false} className="text-2xl font-semibold mt-1" />
          </div>
          <div className="flex rounded-full border border-line p-0.5">
            {[[7, "7d"], [30, "30d"], [60, "60d"], [90, "90d"]].map(([n, l]) => (
              <button key={l} onClick={() => setRange(n as number)} className={`px-3 h-7 rounded-full text-[12px] num ${range === n ? "bg-card-2 text-fg" : "text-muted"}`}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-6">
          {prices.length > 1 ? <AreaChart data={prices} height={260} labels={(i) => floors[i].day} /> : <div className="text-sm text-muted">The chart starts once there are two days of listings.</div>}
        </div>
      </div>
      <div className="panel p-5">
        <div className="label">Daily volume, last 30 days</div>
        <div className="mt-1 text-2xl font-semibold"><Tez v={vols.reduce((a, b) => a + b, 0)} /></div>
        <div className="mt-10">
          <Columns data={vols} label="Daily volume" tip={(i) => <><Tez v={days[i].vol} compact={false} className="font-semibold" /> <span className="opacity-60">{days[i].sales} sales, {days[i].day}</span></>} />
        </div>
      </div>
      <div className="panel p-5">
        <div className="label">Listing distribution</div>
        <div className="mt-1 text-sm text-muted">{buckets.n} active listings</div>
        <div className="mt-10">
          <Columns
            data={buckets.b}
            label="Listings by price"
            tip={(i) => {
              const step = (buckets.hi - buckets.lo) / buckets.b.length;
              return <><b>{buckets.b[i]} listed</b> <span className="opacity-60"><Tez v={+(buckets.lo + i * step).toPrecision(3)} /> to <Tez v={+(buckets.lo + (i + 1) * step).toPrecision(3)} /></span></>;
            }}
          />
        </div>
        <div className="flex justify-between text-[11px] text-dim mt-2 num">
          <Tez v={buckets.lo} /> <Tez v={buckets.hi} />
        </div>
      </div>
      <div className="panel p-5 lg:col-span-2">
        <div className="label">Sales, last 30 days</div>
        <div className="mt-1 text-sm text-muted">{sales ? `${sales.length}${sales.length === 500 ? " newest" : ""} sales. Each dot is one; select it to open the item.` : "Loading…"}</div>
        {sales && sales.length > 0 && <div className="mt-6"><SaleScatter sales={sales} slug={c.slug} days={30} /></div>}
      </div>
      {holders && (
        <>
          <div className="panel p-5">
            <div className="label">Holders by units held</div>
            <div className="mt-1 text-sm text-muted">{fmtNum(holders.holders)} holders of {fmtNum(holders.units)} units</div>
            <div className="mt-10">
              <Columns data={holders.bands.map((b) => b.holders)} names={holders.bands.map((b) => b.label)} label="Holders by units held" tip={(i) => <><b>{holders.bands[i].holders} holders</b> <span className="opacity-60">with {holders.bands[i].label}</span></>} />
            </div>
          </div>
          <div className="panel p-5">
            <div className="label">Largest holders</div>
            <div className="mt-1 text-sm text-muted">The ten largest hold {holders.top10Pct}% of all units</div>
            <table className="w-full text-sm mt-4">
              <tbody>
                {holders.top.map((h) => (
                  <tr key={h.owner} className="border-t border-line">
                    <td className="py-1.5"><Link href={`/profile/${h.owner}`} className="inline-flex items-center gap-2 num hover:text-brand"><Avatar addr={h.owner} size={18} /> {shortAddr(h.owner)}</Link></td>
                    <td className="py-1.5 text-right num">{fmtNum(h.units)}</td>
                    <td className="py-1.5 text-right num text-muted w-16">{h.pct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <TraitFloors c={c} />
    </div>
  );
}

/** What each trait costs at least, next to the collection's floor. */
function TraitFloors({ c }: { c: Collection }) {
  const [all, setAll] = useState(false);
  const traits = useApi<{ traits: TraitStat[] }>(`/v1/collections/${c.slug}/traits`, { ttl: 60_000 }).data?.traits;
  const rows = useMemo(() => [...(traits ?? [])].sort((a, b) => (b.floor ?? -1) - (a.floor ?? -1) || a.count - b.count), [traits]);
  if (!rows.length) return null;
  return (
    <div className="panel lg:col-span-2 overflow-x-auto">
      <div className="label px-5 pt-5">Trait floors</div>
      <table className="w-full text-sm min-w-[560px] mt-2">
        <thead>
          <tr className="text-left text-[12px] text-muted">
            {["Trait", "Items", "Listed", "Floor", "Over collection floor"].map((h, i) => <th key={h} className={`font-medium px-5 py-2 ${i ? "text-right" : ""}`}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, all ? undefined : 12).map((t) => (
            <tr key={`${t.type}:${t.value}`} className="border-t border-line">
              <td className="px-5 py-2"><span className="text-muted">{t.type}</span> {t.value}</td>
              <td className="px-5 py-2 text-right num">{t.count}</td>
              <td className="px-5 py-2 text-right num">{t.listed}</td>
              <td className="px-5 py-2 text-right"><Tez v={t.floor} compact={false} /></td>
              <td className="px-5 py-2 text-right num">{t.floor == null || !c.floor ? <span className="text-dim">—</span> : t.floor <= c.floor ? <span className="text-muted">at floor</span> : `+${((t.floor / c.floor - 1) * 100).toFixed(0)}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 12 && !all && <button className="btn btn-soft my-4 mx-auto block" onClick={() => setAll(true)}>Show all {rows.length}</button>}
    </div>
  );
}

function About({ c }: { c: Collection }) {
  const { config } = useCatalog();
  return (
    <div className="pt-5 grid lg:grid-cols-[1.5fr_1fr] gap-6">
      <div className="panel p-6">
        <div className="display text-2xl font-semibold">About {c.name}</div>
        <p className="text-muted mt-3 leading-relaxed">{c.description}</p>
        <div className="mt-6 flex flex-wrap gap-2">
          <span className="chip"><Globe className="w-3.5 h-3.5" /> Website</span>
          <span className="chip">TZIP-21 metadata</span>
          <span className="chip">IPFS pinned</span>
        </div>
      </div>
      <div className="panel p-6 space-y-3 text-sm">
        {[
          ["Contract", shortAddr(c.contract)],
          ["Standard", "FA2 (TZIP-12)"],
          ["Metadata", "TZIP-21"],
          ["Creator", c.creator],
          ["Creator earnings", `${c.royalty}%`],
          ["Marketplace fee", `${config.feeBps / 100}%`],
          ["Chain", `Tezos ${config.network}`],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between">
            <span className="text-muted">{k}</span>
            <span className="num">{v}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
