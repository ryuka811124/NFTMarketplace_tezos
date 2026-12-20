"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRightLeft, ShoppingCart, Star, Tag, Zap } from "lucide-react";
import Artwork from "./Artwork";
import { OwnerChip } from "./Cards";
import { Empty, Tez } from "./ui";
import { get } from "@/lib/api";
import { useCatalog } from "@/lib/catalog";
import { fmtAgo, type Activity, type ActivityKind } from "@/lib/data";
import { useApi } from "@/lib/use-api";

/* --------------------------------------------------------------- activity */
const KIND: Record<ActivityKind, { label: string; icon: React.ElementType; cls: string }> = {
  sale: { label: "Sale", icon: ShoppingCart, cls: "text-mint" },
  list: { label: "Listing", icon: Tag, cls: "text-fg" },
  offer: { label: "Offer", icon: Zap, cls: "text-sand" },
  transfer: { label: "Transfer", icon: ArrowRightLeft, cls: "text-muted" },
  mint: { label: "Mint", icon: Star, cls: "text-violet" },
};

type Feed = { activity: Activity[]; nextBefore: number | null };

/** Activity of a collection, an account, or (with `rows`) of one item. */
export default function ActivityTable({ slug, address, rows: fixed }: { slug?: string; address?: string; rows?: Activity[] }) {
  const [kinds, setKinds] = useState<ActivityKind[]>([]);
  const { bySlug } = useCatalog();
  const query = `${address ? `/v1/accounts/${address}/activity?` : `/v1/activity?${slug ? `collection=${encodeURIComponent(slug)}&` : ""}`}limit=40${kinds.length ? `&kind=${kinds.join(",")}` : ""}`;
  const { data, loading } = useApi<Feed>(fixed ? null : query, { every: 30_000 });
  const [older, setOlder] = useState<Feed | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setOlder(null), [query]);

  const rows = fixed ?? [...(data?.activity ?? []), ...(older?.activity ?? [])];
  const next = older ? older.nextBefore : data?.nextBefore;
  const more = () => {
    setBusy(true);
    get<Feed>(`${query}&before=${next}`)
      .then((p) => setOlder((o) => ({ activity: [...(o?.activity ?? []), ...p.activity], nextBefore: p.nextBefore })))
      .catch(() => {})
      .finally(() => setBusy(false));
  };

  return (
    <div className="pt-5">
      {!fixed && (
        <div className="flex flex-wrap gap-2 mb-4">
          {(Object.keys(KIND) as ActivityKind[]).map((k) => {
            const on = kinds.includes(k);
            return (
              <button key={k} className="chip" data-on={on} onClick={() => setKinds(on ? kinds.filter((x) => x !== k) : [...kinds, k])}>
                {KIND[k].label}
              </button>
            );
          })}
        </div>
      )}
      {rows.length === 0 && !loading ? (
        <Empty title="No activity yet" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="text-[11px] uppercase tracking-wider text-dim border-b border-line">
                <th className="text-left font-medium py-3">Event</th>
                {!fixed && <th className="text-left font-medium">Item</th>}
                <th className="text-right font-medium">Price</th>
                <th className="text-left font-medium pl-6">From</th>
                <th className="text-left font-medium">To</th>
                <th className="text-right font-medium">Time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => {
                const K = KIND[a.kind];
                const c = bySlug.get(a.slug);
                return (
                  <tr key={a.id} className="border-b border-line hover:bg-card">
                    <td className="py-3">
                      <span className={`inline-flex items-center gap-2 font-medium ${K.cls}`}>
                        <K.icon className="w-4 h-4" /> {K.label}
                        {a.amount > 1 && <span className="num text-dim">×{a.amount}</span>}
                      </span>
                    </td>
                    {!fixed && (
                      <td>
                        <Link href={`/item/${a.slug}/${a.itemId}`} className="flex items-center gap-2.5 hover:underline underline-offset-4">
                          <span className="w-8 h-8 rounded-lg overflow-hidden">
                            {c && <Artwork w={48} style={c.style} seed={a.item.seed} photo={a.item.photo} palette={c.palette} hint={a.item.hint} className="w-full h-full" />}
                          </span>
                          {a.item.name}
                        </Link>
                      </td>
                    )}
                    <td className="text-right">
                      <Tez v={a.price} compact={false} />
                      {a.excluded && <div className="text-[11px] text-dim" title="Left out of volume and rankings by our automatic checks.">Not counted</div>}
                    </td>
                    <td className="pl-6">{a.from === "Mint" ? <span className="text-dim">Null address</span> : <OwnerChip addr={a.from} />}</td>
                    <td>{a.to ? <OwnerChip addr={a.to} /> : <span className="text-dim">—</span>}</td>
                    <td className="text-right text-muted num">{fmtAgo(a.agoMin)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {!fixed && next != null && (
        <button className="btn btn-soft mt-4 mx-auto block" disabled={busy} onClick={more}>
          {busy ? "Loading…" : "Show older"}
        </button>
      )}
    </div>
  );
}
