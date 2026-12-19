"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Building2, Check, Clock, FileText, Gamepad2, Heart, Maximize2, Plus, Share2, ShieldCheck, Tag, Users, X } from "lucide-react";
import Artwork from "@/components/Artwork";
import CollectionLogo from "@/components/CollectionLogo";
import ActivityTable from "@/components/ActivityTable";
import { ItemCard, OwnerChip } from "@/components/Cards";
import { AreaChart, CatBadge, Empty, Modal, Tez, Usd, Verified } from "@/components/ui";
import type { ItemDetail, Page } from "@/lib/api";
import { useCatalog, useCollection, useUsd } from "@/lib/catalog";
import { fmtAgo, shortAddr, type Collection } from "@/lib/data";
import { isMine, useStore } from "@/lib/store";
import { useApi } from "@/lib/use-api";

const DAY = 86_400_000;

/** "in 3d 4h", or "no expiry". */
function until(iso: string | null) {
  if (!iso) return "no expiry";
  const h = Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 3_600_000));
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h`;
}

export default function ItemView({ initial }: { initial: ItemDetail }) {
  const { slug, id } = initial.item;
  const c = useCollection(slug);
  const { down, retry } = useCatalog();
  if (!c)
    return (
      <div className="mx-auto max-w-xl px-4 pt-24">
        <Empty title={down ? "The collection could not load" : "Loading…"} action={down ? <button className="btn btn-primary" onClick={retry}>Try again</button> : undefined} />
      </div>
    );
  return <ItemPage key={`${slug}:${id}`} c={c} initial={initial} />;
}

function ItemPage({ c, initial }: { c: Collection; initial: ItemDetail }) {
  const { slug, id } = initial.item;
  const detail = useApi<ItemDetail>(`/v1/items/${slug}/${id}`, { initial, every: 20_000 }).data ?? initial;
  const more = (useApi<Page>(`/v1/collections/${slug}/items?limit=6&sort=rec&status=listed`, { ttl: 60_000 }).data?.items ?? [])
    .filter((x) => x.id !== id)
    .slice(0, 5);
  const store = useStore();
  const { config } = useCatalog();
  const toUsd = useUsd();
  const [full, setFull] = useState(false);
  const [offerOpen, setOfferOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [range, setRange] = useState(60);

  const it = store.view(detail.item);
  const mine = isMine(store, detail.item);
  const inCart = store.cart.includes(it.key);
  const liked = store.liked.includes(it.key);
  const sales = useMemo(() => {
    const since = Date.now() - range * DAY;
    return detail.priceHistory.filter((p) => new Date(p.t).getTime() >= since);
  }, [detail.priceHistory, range]);
  const offers = [
    ...store.offers.filter((o) => o.key === it.key).map((o, i) => ({ key: `mine-${i}`, price: o.amount, from: "", kind: "item", exp: o.expires, mine: true })),
    ...detail.offers.map((o) => ({ key: `${o.marketplace}-${o.id}`, price: o.price, from: o.bidder, kind: o.kind, exp: until(o.expiresAt), mine: o.bidder === store.wallet?.address })),
  ].sort((a, b) => b.price - a.price);
  const shown = it.price ?? it.lastSale;
  const last = detail.activity[0];

  const media = <Artwork w={720} style={c.style} seed={it.seed} photo={it.photo} palette={c.palette} hint={it.traits[0]?.value} className="w-full h-full" />;

  return (
    <div className="mx-auto max-w-[1480px] px-4 sm:px-6 pt-8">
      <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] gap-8 xl:gap-12">
        {/* ---------- media column */}
        <div className="space-y-4 lg:sticky lg:top-24 self-start">
          <div className="relative panel overflow-hidden aspect-square">
            {media}
            <div className="absolute top-3 left-3 right-3 flex justify-between">
              <CatBadge cat={c.category} className="bg-black/55! backdrop-blur" />
              <div className="flex gap-1.5">
                <button onClick={() => store.toggleLike(it.key)} className="h-8 px-3 rounded-full bg-black/55 backdrop-blur text-white text-[12px] inline-flex items-center gap-1.5">
                  <Heart className={`w-3.5 h-3.5 ${liked ? "fill-brand text-brand" : ""}`} /> {it.likes + (liked ? 1 : 0)}
                </button>
                <button onClick={() => setFull(true)} className="w-8 h-8 rounded-full bg-black/55 backdrop-blur text-white grid place-items-center" aria-label="Fullscreen">
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
          <div className="panel p-5">
            <div className="label mb-3">Traits</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {it.traits.map((t) => (
                <Link key={t.type} href={`/collection/${slug}?trait=${encodeURIComponent(`${t.type}:${t.value}`)}`} className="rounded-xl bg-card-2 hover:bg-line-2 p-3 transition-colors">
                  <div className="text-[11px] uppercase tracking-wider text-dim">{t.type}</div>
                  <div className="font-semibold mt-0.5 truncate">{t.value}</div>
                  <div className="text-[12px] text-muted num mt-0.5">{t.rarity}% have this</div>
                </Link>
              ))}
              <div className="rounded-xl bg-card-2 p-3">
                <div className="text-[11px] uppercase tracking-wider text-dim">Rarity rank</div>
                <div className="font-semibold mt-0.5 num">#{it.rank}</div>
                <div className="text-[12px] text-muted num mt-0.5">of {c.supply}</div>
              </div>
            </div>
          </div>
        </div>

        {/* ---------- info column */}
        <div className="min-w-0">
          <Link href={`/collection/${slug}`} className="inline-flex items-center gap-2 text-sm text-muted hover:text-fg">
            <span className="w-6 h-6 rounded-md overflow-hidden">
              <CollectionLogo c={c} className="w-full h-full" />
            </span>
            {c.name} {c.verified && <Verified className="w-4 h-4" />}
          </Link>
          <h1 className="display text-3xl sm:text-[44px] leading-tight font-bold mt-2">{it.name}</h1>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-muted">
            <span className="inline-flex items-center gap-2">
              Owned by {mine ? <span className="text-brand font-medium">you</span> : <OwnerChip addr={it.owner} />}
            </span>
            {detail.holders.length > 1 && (
              <span className="inline-flex items-center gap-1.5 num"><Users className="w-4 h-4" /> {detail.holders.length} holders</span>
            )}
            <button
              className="inline-flex items-center gap-1.5 hover:text-fg"
              onClick={() => {
                navigator.clipboard?.writeText(location.href).catch(() => {});
                store.toast({ title: "Link copied", tone: "info" });
              }}
            >
              <Share2 className="w-4 h-4" /> Share
            </button>
          </div>

          {/* price box */}
          <div className="mt-6 panel overflow-hidden">
            {it.price != null && !mine && it.endsInH > 0 && (
              <div className="px-5 py-3 border-b border-line text-[13px] text-muted flex items-center gap-2">
                <Clock className="w-4 h-4" /> Listing ends in <span className="num text-fg">{Math.floor(it.endsInH / 24)}d {it.endsInH % 24}h</span>
              </div>
            )}
            <div className="p-5">
              <div className="label">{it.price != null ? "Current price" : mine ? "You own this" : "Last sale"}</div>
              <div className="mt-2 flex items-baseline gap-3">
                <Tez v={shown} compact={false} className="text-4xl font-semibold" />
                {shown != null && <span className="text-muted num"><Usd v={shown} compact={false} /></span>}
              </div>
              {c.estate && it.units && shown != null && (
                <div className="mt-1 text-[13px] text-muted num">
                  {it.units} units · implied ${(toUsd(shown) / it.units).toFixed(2)} per unit vs ${c.estate.unitPriceUsd} at issue
                </div>
              )}
              <div className="mt-5 flex flex-wrap gap-2">
                {mine ? (
                  it.price != null ? (
                    <button className="btn btn-ghost flex-1 h-12" onClick={() => { store.unlist(it.key); store.toast({ title: "Listing cancelled", tone: "info" }); }}>
                      <X className="w-4 h-4" /> Cancel listing
                    </button>
                  ) : (
                    <button className="btn btn-primary flex-1 h-12 text-[15px]" onClick={() => setListOpen(true)}>
                      <Tag className="w-4 h-4" /> List for sale
                    </button>
                  )
                ) : (
                  <>
                    {it.price != null && (
                      <>
                        <button className="btn btn-primary flex-1 h-12 text-[15px]" onClick={() => store.requireWallet(() => store.startCheckout([it.key]))}>
                          Buy now
                        </button>
                        <button className="btn btn-ghost h-12 w-12 px-0" onClick={() => store.toggleCart(it.key)} aria-label="Add to cart">
                          {inCart ? <Check className="w-4 h-4 text-brand" /> : <Plus className="w-4 h-4" />}
                        </button>
                      </>
                    )}
                    <button className={`btn ${it.price != null ? "btn-ghost" : "btn-primary"} flex-1 h-12 text-[15px]`} onClick={() => store.requireWallet(() => setOfferOpen(true))}>
                      Make offer
                    </button>
                  </>
                )}
              </div>
              {it.topOffer && !mine && (
                <div className="mt-4 text-[13px] text-muted">
                  Top offer <Tez v={it.topOffer} compact={false} className="text-fg" /> · Collection floor <Tez v={c.floor} className="text-fg" />
                </div>
              )}
            </div>
          </div>

          {/* ecosystem panel */}
          {c.estate && (
            <div className="mt-4 panel p-5" style={{ borderColor: "color-mix(in oklab, var(--sand) 35%, transparent)" }}>
              <div className="flex items-center gap-2 text-sand text-sm font-semibold"><Building2 className="w-4 h-4" /> Property economics</div>
              <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
                <div><div className="label mb-1">Target yield</div><div className="font-semibold text-mint num">{c.estate.targetYield}%</div></div>
                <div><div className="label mb-1">Est. per year</div><div className="font-semibold num">${((it.units ?? 0) * c.estate.unitPriceUsd * c.estate.targetYield / 100).toFixed(0)}</div></div>
                <div><div className="label mb-1">Paid</div><div className="font-semibold">{c.estate.distributions.split(",")[0]}</div></div>
                <div><div className="label mb-1">Location</div><div className="font-semibold">{c.estate.location.split(",")[0]}</div></div>
              </div>
              <div className={`mt-4 rounded-xl p-3 text-[13px] flex items-start gap-2 ${store.verified ? "bg-mint/10 text-mint" : "bg-card-2 text-muted"}`}>
                <ShieldCheck className="w-4 h-4 shrink-0 mt-px" />
                {store.verified ? (
                  "Your address is verified and can hold this interest."
                ) : (
                  <span>
                    Holding this lot requires investor verification.{" "}
                    <button className="text-brand font-medium" onClick={() => store.requireWallet(() => store.setKycOpen(true))}>Verify</button>
                  </span>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {["Operating agreement", "Appraisal 2026", "Title report", "Rent roll"].map((d) => (
                  <span key={d} className="chip"><FileText className="w-3.5 h-3.5" /> {d}</span>
                ))}
              </div>
            </div>
          )}
          {c.game && (
            <div className="mt-4 panel p-5" style={{ borderColor: "color-mix(in oklab, var(--violet) 35%, transparent)" }}>
              <div className="flex items-center gap-2 text-violet text-sm font-semibold"><Gamepad2 className="w-4 h-4" /> In-game utility · {c.game.game}</div>
              <p className="text-sm text-muted mt-2">{c.game.utility}</p>
              <div className="mt-3 text-[13px] text-dim">Liquen Arena reads this token from your wallet when you sign in, so there is nothing to claim.</div>
            </div>
          )}

          {/* price history */}
          <div className="mt-4 panel p-5">
            <div className="flex items-center justify-between">
              <div className="label">Price history</div>
              <div className="flex rounded-full border border-line p-0.5">
                {[[7, "7d"], [30, "30d"], [60, "60d"], [90, "90d"]].map(([n, l]) => (
                  <button key={l} onClick={() => setRange(n as number)} className={`px-3 h-7 rounded-full text-[12px] num ${range === n ? "bg-card-2 text-fg" : "text-muted"}`}>{l}</button>
                ))}
              </div>
            </div>
            <div className="mt-5">
              {sales.length > 1 ? (
                <AreaChart data={sales.map((p) => p.price)} height={200} labels={(i) => new Date(sales[i].t).toLocaleDateString(undefined, { month: "short", day: "numeric" })} />
              ) : (
                <div className="h-[120px] grid place-items-center text-sm text-muted">
                  {sales.length ? `One sale in this period, at ${sales[0].price.toLocaleString()} XTZ.` : "No sales in this period."}
                </div>
              )}
            </div>
          </div>

          {/* offers */}
          <div className="mt-4 panel p-5">
            <div className="label mb-3">Offers</div>
            {offers.length === 0 ? (
              <div className="text-sm text-muted">No offers yet.</div>
            ) : (
              <div className="divide-y divide-line">
                {offers.map((o) => (
                  <div key={o.key} className="flex items-center justify-between py-2.5 text-sm">
                    <Tez v={o.price} compact={false} className="font-medium w-28" />
                    <span className="text-dim num w-20"><Usd v={o.price} /></span>
                    <span className="flex-1 text-muted">{o.mine ? <span className="text-brand">You</span> : <OwnerChip addr={o.from} />}{o.kind === "collection" && <span className="text-dim"> · any item</span>}</span>
                    <span className="text-dim">{o.exp}</span>
                    {mine && !o.mine && (
                      <button className="btn btn-soft h-8 ml-3 text-[12px]" onClick={() => store.toast({ title: "Demo offer", body: "This offer is demo data, so there is nothing to accept on Tezos.", tone: "info" })}>Accept</button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* details */}
          <div className="mt-4 panel p-5 text-sm space-y-2.5">
            <div className="label mb-1">Details</div>
            {[
              ["Contract", shortAddr(c.contract)],
              ["Token ID", String(it.id)],
              ["Token standard", c.category === "estate" ? "FA2 (fungible units)" : "FA2"],
              ["Metadata", "TZIP-21 · IPFS"],
              ["Creator earnings", `${c.royalty}%`],
              ["Marketplace fee", `${config.feeBps / 100}%`],
              ["Last activity", last ? fmtAgo(last.agoMin) : "—"],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between">
                <span className="text-muted">{k}</span>
                <span className="num">{v}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <section className="mt-12">
        <h2 className="display text-2xl font-bold">Item activity</h2>
        <ActivityTable rows={detail.activity} />
      </section>

      <section className="mt-12">
        <div className="flex items-end justify-between mb-4">
          <h2 className="display text-2xl font-bold">More from {c.name}</h2>
          <Link href={`/collection/${slug}`} className="btn btn-soft h-9 text-[13px]">View collection</Link>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
          {more.map((m) => <ItemCard key={m.key} item={m} />)}
        </div>
      </section>

      {full && (
        <div className="fixed inset-0 z-[90] bg-black/90 grid place-items-center p-4" onClick={() => setFull(false)}>
          <div className="w-full max-w-[min(90vh,90vw)] aspect-square rounded-2xl overflow-hidden">{media}</div>
        </div>
      )}
      <OfferModal open={offerOpen} onClose={() => setOfferOpen(false)} itemKey={it.key} floor={c.floor} name={it.name} />
      <ListModal open={listOpen} onClose={() => setListOpen(false)} itemKey={it.key} floor={c.floor} royalty={c.royalty} />
    </div>
  );
}

function OfferModal({ open, onClose, itemKey, floor, name }: { open: boolean; onClose: () => void; itemKey: string; floor: number; name: string }) {
  const store = useStore();
  const [amt, setAmt] = useState(String(+(floor * 0.92).toFixed(2)));
  const [exp, setExp] = useState("7 days");
  const v = parseFloat(amt) || 0;
  return (
    <Modal open={open} onClose={onClose} title="Make an offer">
      <div className="text-sm text-muted -mt-1 mb-4">on <span className="text-fg">{name}</span></div>
      <label className="label">Offer amount</label>
      <div className="relative mt-2">
        <input className="input h-12 text-lg pr-16 num" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" />
        <span className="absolute right-4 top-1/2 -translate-y-1/2 text-muted text-sm">XTZ</span>
      </div>
      <div className="mt-2 flex justify-between text-[12px] text-dim num">
        <span><Usd v={v} compact={false} /></span>
        <span>Floor <Tez v={floor} /></span>
      </div>
      <div className="mt-2 flex gap-2">
        {[0.9, 0.95, 1].map((p) => (
          <button key={p} className="chip" onClick={() => setAmt(String(+(floor * p).toFixed(2)))}>{p === 1 ? "Floor" : `${p * 100}% of floor`}</button>
        ))}
      </div>
      <label className="label block mt-5">Expires in</label>
      <div className="mt-2 grid grid-cols-4 gap-2">
        {["1 day", "3 days", "7 days", "30 days"].map((e) => (
          <button key={e} className="chip justify-center" data-on={exp === e} onClick={() => setExp(e)}>{e}</button>
        ))}
      </div>
      <div className="mt-5 rounded-xl bg-card-2 p-3 text-[12px] text-muted">Your offer is a signed order and nothing is locked in escrow. Your tez only moves if the seller accepts.</div>
      <button
        className="btn btn-primary w-full h-12 mt-5"
        disabled={v <= 0 || v > (store.wallet?.balance ?? 0)}
        onClick={() => {
          store.placeOffer({ key: itemKey, amount: v, expires: exp });
          store.toast({ title: "Offer placed", body: `${v} XTZ · expires in ${exp}`, tone: "ok" });
          onClose();
        }}
      >
        {v > (store.wallet?.balance ?? 0) ? "Insufficient balance" : "Sign offer"}
      </button>
    </Modal>
  );
}

function ListModal({ open, onClose, itemKey, floor, royalty }: { open: boolean; onClose: () => void; itemKey: string; floor: number; royalty: number }) {
  const store = useStore();
  const [amt, setAmt] = useState(String(floor));
  const v = parseFloat(amt) || 0;
  const { feeBps } = useCatalog().config;
  const fee = v * (feeBps / 10_000), roy = v * (royalty / 100);
  return (
    <Modal open={open} onClose={onClose} title="List for sale">
      <label className="label">Price</label>
      <div className="relative mt-2">
        <input className="input h-12 text-lg pr-16 num" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" />
        <span className="absolute right-4 top-1/2 -translate-y-1/2 text-muted text-sm">XTZ</span>
      </div>
      <div className="mt-2 flex gap-2">
        <button className="chip" onClick={() => setAmt(String(floor))}>Floor</button>
        <button className="chip" onClick={() => setAmt(String(+(floor * 1.1).toFixed(2)))}>+10%</button>
      </div>
      <div className="mt-5 rounded-2xl border border-line p-4 space-y-2 text-sm">
        <div className="flex justify-between"><span className="text-muted">Listing price</span><Tez v={v} compact={false} /></div>
        <div className="flex justify-between"><span className="text-muted">Marketplace fee ({feeBps / 100}%)</span><span className="num">−{fee.toFixed(2)}</span></div>
        <div className="flex justify-between"><span className="text-muted">Creator earnings ({royalty}%)</span><span className="num">−{roy.toFixed(2)}</span></div>
        <div className="h-px bg-line" />
        <div className="flex justify-between font-semibold"><span>You receive</span><Tez v={+(v - fee - roy).toFixed(2)} compact={false} /></div>
      </div>
      <button
        className="btn btn-primary w-full h-12 mt-5"
        disabled={v <= 0}
        onClick={() => {
          store.list(itemKey, v);
          store.toast({ title: "Listed for sale", body: `${v} XTZ`, tone: "ok" });
          onClose();
        }}
      >
        Sign listing
      </button>
    </Modal>
  );
}
