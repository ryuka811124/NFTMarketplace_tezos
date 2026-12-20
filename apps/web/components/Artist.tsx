"use client";

import { ExternalLink } from "lucide-react";
import { ItemCard, OwnerChip } from "@/components/Cards";
import { Columns } from "@/components/charts";
import { CardSkeletons, Empty, Stat, Tez } from "@/components/ui";
import type { ArtistFigures, Provenance as Chain } from "@/lib/api";
import { fmtNum, fmtUsd } from "@/lib/data";
import { explorerUrl } from "@/lib/tx";
import { useApi } from "@/lib/use-api";
import { useItemPages } from "@/lib/use-pages";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const month = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });

/** Works, earnings and shows of whoever made something at this address. */
export function ArtistTab({ address, figures: f }: { address: string; figures: ArtistFigures }) {
  const works = useItemPages(`/v1/accounts/${address}/items?by=creator&limit=20&sort=liked`);
  return (
    <div className="space-y-4">
      <div className="panel p-5 grid grid-cols-2 sm:grid-cols-5 gap-5">
        <Stat label="Works"><span className="num">{f.works.toLocaleString("en-US")}</span></Stat>
        <Stat label="Collectors"><span className="num">{f.collectors.toLocaleString("en-US")}</span></Stat>
        <Stat label="Own sales"><Tez v={f.firstSales} /></Stat>
        <Stat label="Creator earnings"><Tez v={f.royalties} /><div className="text-[12px] text-dim font-normal">{fmtUsd(f.royaltiesUsd)} at the time</div></Stat>
        <Stat label="Highest sale"><Tez v={f.highestSale} /></Stat>
      </div>
      <div className="grid lg:grid-cols-2 gap-4 items-start">
        {f.byMonth.length > 1 && (
          <section className="panel p-5">
            <h2 className="font-semibold">Creator earnings by month, in tez</h2>
            <div className="mt-6"><Columns data={f.byMonth.map((m) => m.royalties)} names={f.byMonth.map((m) => month(m.month))} tip={(i) => `${month(f.byMonth[i].month)}: ${fmtNum(f.byMonth[i].royalties)} tez`} label="Creator earnings by month" /></div>
          </section>
        )}
        {f.exhibitions.length > 0 && (
          <section className="panel p-5">
            <h2 className="font-semibold">Exhibitions</h2>
            <ul className="mt-3 divide-y divide-line text-sm">
              {[...f.exhibitions].sort((a, b) => b.year - a.year).map((e, i) => (
                <li key={i} className="py-2.5 flex gap-4">
                  <span className="num text-muted w-12">{e.year}</span>
                  <span className="flex-1"><span className="font-medium">{e.title}</span><span className="block text-muted">{e.place}</span></span>
                  {e.url?.startsWith("https://") && <a href={e.url} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-brand" aria-label={`About ${e.title}`}><ExternalLink className="w-4 h-4" /></a>}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-[12px] text-dim">As the artist gives them. We do not check them.</p>
          </section>
        )}
      </div>
      <p className="text-[12px] text-dim">{f.demo && "Includes demo data. "}Earnings count the creator share of later sales on Terrastra. Sales on other sites are not included.</p>
      {works.first ? <CardSkeletons n={5} className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4" /> : !works.items.length ? <Empty title="No works yet" /> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">{works.items.map((it) => <ItemCard key={it.key} item={it} />)}</div>
          {works.hasMore && <button className="btn btn-soft mt-2 mx-auto block" disabled={works.busy} onClick={works.more}>{works.busy ? "Loading…" : "Show more"}</button>}
        </>
      )}
    </div>
  );
}

const WORD = { mint: "Minted to", sale: "Bought by", transfer: "Sent to" };

/** Every owner of an item, from its creator to today. */
export function ProvenancePanel({ slug, id }: { slug: string; id: number }) {
  const p = useApi<Chain>(`/v1/items/${slug}/${id}/provenance`).data;
  if (!p) return null;
  return (
    <div className="mt-4 panel p-5">
      <div className="label">Provenance</div>
      <ol className="mt-4 text-sm max-h-96 overflow-y-auto">
        <li className="pl-6 pb-4 relative">
          <Dot on line={p.steps.length > 0} />
          <div className="flex flex-wrap items-center gap-x-2"><span className="text-muted">Created by</span> <OwnerChip addr={p.creator} /></div>
          <div className="text-[12px] text-dim mt-0.5">{p.editions > 1 ? `${p.editions.toLocaleString("en-US")} editions` : "One of one"}{p.frozen ? ", and its metadata can no longer change" : ""}</div>
        </li>
        {p.steps.map((s, i) => (
          <li key={i} className="pl-6 pb-4 last:pb-0 relative">
            <Dot on={i === p.steps.length - 1} line={i < p.steps.length - 1} />
            <div className="flex flex-wrap items-center gap-x-2"><span className="text-muted">{WORD[s.kind]}</span> <OwnerChip addr={s.to} />{s.amount > 1 && <span className="text-muted">{s.amount} units</span>}
            {s.price != null && <><span className="text-muted">for</span> <Tez v={s.price} compact={false} /></>}</div>
            <div className="text-[12px] text-dim mt-0.5">{day(s.at)}{s.op && <> · <a href={explorerUrl(s.op)} target="_blank" rel="noopener noreferrer" className="text-brand">operation</a></>}</div>
          </li>
        ))}
      </ol>
      {!p.steps.length && <p className="mt-3 text-[13px] text-muted">It has not changed hands yet.</p>}
      {p.demo && <p className="mt-3 text-[12px] text-dim">Demo history.</p>}
    </div>
  );
}

const Dot = ({ on, line }: { on: boolean; line: boolean }) => (
  <>
    {line && <span className="absolute left-[4.5px] top-2 -bottom-2 w-px bg-line-2" />}
    <span className={`absolute left-0 top-1.5 w-2.5 h-2.5 rounded-full ${on ? "bg-brand" : "bg-dim"}`} />
  </>
);
