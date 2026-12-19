"use client";

import Link from "next/link";
import { useState } from "react";
import { Download } from "lucide-react";
import { AreaChart, Empty, Tez } from "@/components/ui";
import type { PortfolioData, RentShare } from "@/lib/api";
import { API_URL } from "@/lib/chain";
import { useCatalog } from "@/lib/catalog";
import { claimRent } from "@/lib/calls";
import { fmtUsd } from "@/lib/data";
import { useTx } from "@/lib/use-tx";
import { useApi } from "@/lib/use-api";

/** A gain or a loss: a sign as well as a colour. */
function Gain({ v }: { v: number | null }) {
  if (v == null) return <span className="text-dim" title="The cost is not known">—</span>;
  return (
    <span className={`inline-flex items-baseline ${v > 0 ? "text-mint" : v < 0 ? "text-rose" : ""}`}>
      {v > 0 ? "+" : v < 0 ? "−" : ""}
      <Tez v={Math.abs(v)} compact={false} />
    </span>
  );
}

/** Rent that waits for this holder. One operation collects all of a contract's payouts. */
function RentToCollect({ address }: { address: string }) {
  const { data, refresh } = useApi<{ rent: RentShare[] }>(`/v1/accounts/${address}/rent`, { every: 60_000 });
  const tx = useTx();
  const due = (data?.rent ?? []).filter((r) => !r.claimedAt && Date.parse(r.deadline) > Date.now());
  if (!due.length) return null;
  const total = due.reduce((a, r) => a + r.amount, 0);
  const byContract = Map.groupBy(due, (r) => r.rentContract);
  return (
    <div className="panel p-5 flex flex-wrap items-center justify-between gap-4">
      <div>
        <div className="label">Rent to collect</div>
        <div className="text-2xl font-semibold mt-1"><Tez v={total} compact={false} /></div>
        <div className="text-[13px] text-muted mt-1">{due.map((r) => `${r.name}, ${r.period}`).join(" · ")}</div>
      </div>
      <button className="btn btn-primary h-12 px-6" disabled={tx.busy} onClick={async () => {
        if (await tx.run("Rent collected", [...byContract].map(([rent, rows]) => claimRent(rent, address, rows.map((r) => r.id))))) refresh();
      }}>
        {tx.label ?? "Collect"}
      </button>
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default function Portfolio({ address, demo }: { address: string; demo: number }) {
  const { bySlug } = useCatalog();
  const [range, setRange] = useState(90);
  const [all, setAll] = useState(false);
  const { data } = useApi<PortfolioData>(`/v1/accounts/${address}/portfolio`, { every: 60_000 });
  const history = useApi<{ history: { day: string; value: number }[] }>(`/v1/accounts/${address}/portfolio/history?days=365`, { ttl: 60_000 }).data?.history ?? [];
  if (!data) return <div className="panel h-72 animate-pulse" />;
  const t = data.totals;
  if (!data.positions.length && !data.years.length)
    return <Empty title="No portfolio yet" body={demo ? "Demo purchases are not counted here: nothing was paid for them." : "Once you buy or mint something, its value and your gains show up here."} />;

  const rows = [...data.positions].sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  // Start where there was something to value, at most the chosen range ago.
  const shown = history.slice(-range);
  const line = shown.slice(Math.max(0, shown.findIndex((d) => d.value > 0) - 1));
  const usd = (n: number) => fmtUsd(n * data.xtzUsd, false);
  const tiles = [
    { label: "Value at floor", v: <Tez v={t.value} compact={false} />, note: usd(t.value) },
    { label: "Unrealised gain", v: <Gain v={t.unrealised} />, note: t.unknownCost ? `without ${plural(t.unknownCost, "item", "items")} of unknown cost` : `on a cost of ${t.cost.toLocaleString("en-US", { maximumFractionDigits: 2 })} tez` },
    { label: "Realised gain", v: <Gain v={t.realised} />, note: t.salesUnknownCost ? `without ${plural(t.salesUnknownCost, "sale", "sales")} of unknown cost` : `${plural(t.sales, "sale", "sales")}, after fees` },
    { label: "Rent received", v: <Tez v={t.rent} compact={false} />, note: `${fmtUsd(t.rentUsd, false)} when claimed` },
  ];
  return (
    <div className="space-y-4">
      <RentToCollect address={address} />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {tiles.map((x) => (
          <div key={x.label} className="panel p-5">
            <div className="label">{x.label}</div>
            <div className="text-2xl font-semibold mt-1">{x.v}</div>
            <div className="text-[12px] text-muted mt-1">{x.note}</div>
          </div>
        ))}
      </div>
      <div className="panel p-5">
        <div className="flex items-center justify-between gap-4">
          <div className="label">Value at each day&apos;s floor</div>
          <div className="flex rounded-full border border-line p-0.5">
            {([[30, "30d"], [90, "90d"], [365, "1y"]] as const).map(([n, l]) => (
              <button key={l} onClick={() => setRange(n)} aria-pressed={range === n} className={`px-3 h-7 rounded-full text-[12px] num ${range === n ? "bg-card-2 text-fg" : "text-muted"}`}>{l}</button>
            ))}
          </div>
        </div>
        <div className="mt-6">
          {line.length > 1 && line.some((d) => d.value) ? <AreaChart data={line.map((d) => d.value)} height={240} labels={(i) => line[i].day} /> : <div className="text-sm text-muted">The chart starts once there are two days to show.</div>}
        </div>
      </div>
      {rows.length > 0 && (
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="text-left text-[12px] text-muted">
                {["Item", "Units", "Cost", "Value at floor", "Gain"].map((h, i) => <th key={h} className={`font-medium px-5 py-3 ${i ? "text-right" : ""}`}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, all ? undefined : 25).map((p) => (
                <tr key={`${p.slug}:${p.tokenId}`} className="border-t border-line hover:bg-card-2">
                  <td className="px-5 py-3">
                    <Link href={`/item/${p.slug}/${p.tokenId}`} className="font-medium hover:text-brand">{p.name}</Link>
                    <div className="text-[12px] text-muted">{bySlug.get(p.slug)?.name ?? p.slug}</div>
                  </td>
                  <td className="px-5 py-3 text-right num">{p.amount}</td>
                  <td className="px-5 py-3 text-right"><Tez v={p.cost} compact={false} /></td>
                  <td className="px-5 py-3 text-right"><Tez v={p.value} compact={false} /></td>
                  <td className="px-5 py-3 text-right"><Gain v={p.gain} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 25 && !all && <button className="btn btn-soft my-4 mx-auto block" onClick={() => setAll(true)}>Show all {rows.length}</button>}
        </div>
      )}
      {data.years.length > 0 && (
        <div className="panel p-5 flex flex-wrap items-center gap-x-6 gap-y-3 justify-between">
          <div className="max-w-2xl">
            <div className="font-semibold">Records for your tax return</div>
            <p className="text-[13px] text-muted mt-1">
              Every purchase, sale, mint, transfer and rent payment, in tez and US dollars at the time. The oldest units count as sold first. Network fees are not included, your country may use other rules, and gains on items with an unknown cost are left empty.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {data.years.map((y) => (
              <a key={y} className="btn btn-soft" href={`${API_URL}/v1/accounts/${address}/tax.csv?year=${y}`} download>
                <Download className="w-4 h-4" /> {y} (CSV)
              </a>
            ))}
          </div>
        </div>
      )}
      {demo > 0 && <p className="text-[13px] text-muted">Demo purchases are not counted here: nothing was paid for them.</p>}
    </div>
  );
}
