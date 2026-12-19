"use client";

import Link from "next/link";
import Artwork from "@/components/Artwork";
import { OwnerChip } from "@/components/Cards";
import { Tez } from "@/components/ui";
import type { AccountOffer } from "@/lib/api";
import { acceptOffer, cancelOffer } from "@/lib/calls";
import { useCatalog, useItems } from "@/lib/catalog";
import { useStore } from "@/lib/store";
import { useTx } from "@/lib/use-tx";

/** Offers of an account, with what can be done about each. */
export default function OfferList({ title, rows, action }: { title: string; rows: AccountOffer[]; action?: "accept" | "withdraw" }) {
  const store = useStore();
  const tx = useTx();
  const { bySlug, config } = useCatalog();
  const { items } = useItems(rows.flatMap((r) => r.itemKey ?? []));
  const market = config.contracts.marketplace;
  if (!rows.length) return null;
  return (
    <section>
      <h2 className="label mb-3">{title}</h2>
      <div className="panel divide-y divide-line">
        {rows.map((o) => {
          const c = bySlug.get(o.slug);
          if (!c) return null;
          const it = items.find((x) => x.key === o.itemKey);
          const expired = o.expiresAt != null && new Date(o.expiresAt) < new Date();
          return (
            <div key={`${o.marketplace}-${o.id}-${o.itemKey}`} className="flex items-center gap-4 p-4">
              <span className="w-12 h-12 rounded-lg overflow-hidden shrink-0">
                <Artwork w={56} style={c.style} seed={it?.seed ?? 7} photo={it?.photo ?? c.cover} palette={c.palette} hint={it?.traits[0]?.value} className="w-full h-full" />
              </span>
              <span className="flex-1 min-w-0">
                <Link href={it ? `/item/${it.slug}/${it.id}` : `/collection/${c.slug}`} className="block font-medium truncate hover:underline underline-offset-4">
                  {it?.name ?? (o.criteria ? `Any item with ${o.criteria}` : `Any item of ${c.name}`)}
                </Link>
                <span className="text-[12px] text-dim flex flex-wrap items-center gap-x-2">
                  {c.name}
                  {action === "accept" && <OwnerChip addr={o.bidder} />}
                  {o.expiresAt && <span>{expired ? "expired" : `until ${new Date(o.expiresAt).toLocaleDateString()}`}</span>}
                </span>
              </span>
              <Tez v={o.price} compact={false} className="font-semibold" />
              {o.marketplace === market && action === "withdraw" && (
                <button className="btn btn-soft h-9 text-[13px]" disabled={tx.busy} onClick={() => tx.run("Offer withdrawn", cancelOffer(market, o.id))}>
                  Withdraw
                </button>
              )}
              {o.marketplace === market && action === "accept" && it && (
                <button
                  className="btn btn-primary h-9 text-[13px]"
                  disabled={tx.busy}
                  onClick={() => tx.run(`${it.name} sold for ${o.price} XTZ`, acceptOffer(market, { offerId: o.id, fa2: c.contract, tokenId: it.id, owner: store.wallet!.address, keepListing: it.price != null }))}
                >
                  Accept
                </button>
              )}
            </div>
          );
        })}
      </div>
      {tx.label && <p className="text-[13px] text-muted mt-2">{tx.label}</p>}
    </section>
  );
}
