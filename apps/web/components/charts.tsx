"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Tez } from "@/components/ui";
import { fmtNum } from "@/lib/data";

/** A note over a chart. It stays inside the chart's sides. */
function Tip({ left, top = 0, children }: { left: number; top?: number; children: ReactNode }) {
  return (
    <div
      className="absolute z-10 rounded-lg bg-fg text-bg px-2 py-1 text-xs pointer-events-none whitespace-nowrap"
      style={{ left: `${left}%`, top, transform: `translateX(-${Math.max(0, Math.min(100, left))}%)` }}
    >
      {children}
    </div>
  );
}

/** Bars that share one scale. `tip` says what the bar under the pointer is. */
export function Columns({ data, tip, label, height = 160, color = "var(--brand)", names }: {
  data: number[];
  tip: (i: number) => ReactNode;
  /** What the chart shows, for screen readers. */
  label: string;
  height?: number;
  color?: string;
  /** A name and the value at every bar. For a few bars only. */
  names?: string[];
}) {
  const [on, setOn] = useState<number | null>(null);
  const max = Math.max(...data, 1e-9);
  const gap = names ? 8 : 2;
  return (
    <div className="relative" role="img" aria-label={label} onMouseLeave={() => setOn(null)}>
      {on != null && on < data.length && <Tip left={((on + 0.5) / data.length) * 100} top={-30}>{tip(on)}</Tip>}
      <div className="flex" style={{ height }}>
        {data.map((v, i) => (
          // The whole column reacts, not only its bar.
          <div key={i} className="flex-1 min-w-0 flex flex-col justify-end items-center" style={{ paddingInline: gap / 2 }} onMouseEnter={() => setOn(i)}>
            {names && <span className="num text-[12px] mb-1">{fmtNum(v)}</span>}
            <div className="w-full max-w-14 rounded-t transition-opacity" style={{ height: v ? `max(2px, ${(v / max) * (names ? 84 : 100)}%)` : 0, background: color, opacity: on == null || on === i ? 1 : 0.45 }} />
          </div>
        ))}
      </div>
      <div className="h-px bg-line-2" />
      {names && (
        <div className="flex mt-2 text-[11px] text-dim">
          {names.map((n) => <span key={n} className="flex-1 text-center">{n}</span>)}
        </div>
      )}
    </div>
  );
}

export interface Sale {
  at: string;
  price: number;
  id: number;
  name: string;
}

/** Each sale of a period, by time and price. A dot opens its item. */
export function SaleScatter({ sales, slug, days, height = 220 }: { sales: Sale[]; slug: string; days: number; height?: number }) {
  const [on, setOn] = useState<Sale | null>(null);
  const [end] = useState(() => Date.now());
  const start = end - days * 86_400_000;
  const top = Math.max(...sales.map((s) => s.price)) * 1.08;
  const x = (s: Sale) => Math.max(0, Math.min(100, ((Date.parse(s.at) - start) / (end - start)) * 100));
  const y = (p: number) => height - (p / top) * height;
  const day = (t: number | string) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return (
    <div>
      <div className="relative pl-14">
        <div className="relative" style={{ height }} onMouseLeave={() => setOn(null)}>
          {[0, 0.5, 1].map((f) => (
            <div key={f} className="absolute inset-x-0 h-px bg-line" style={{ top: y(top * f) }}>
              <span className="absolute -left-14 w-12 -top-2 text-right text-[11px] text-dim"><Tez v={+(top * f).toPrecision(2)} /></span>
            </div>
          ))}
          {sales.map((s, i) => (
            <Link
              key={i}
              href={`/item/${slug}/${s.id}`}
              aria-label={`${s.name}, ${s.price} tez, ${day(s.at)}`}
              className="absolute w-5 h-5 -ml-2.5 -mt-2.5 grid place-items-center hover:z-10"
              style={{ left: `${x(s)}%`, top: y(s.price) }}
              onMouseEnter={() => setOn(s)}
              onFocus={() => setOn(s)}
              onBlur={() => setOn(null)}
            >
              <span className={`w-2.5 h-2.5 rounded-full bg-brand ring-2 ring-card transition-transform ${on === s ? "scale-150" : ""}`} />
            </Link>
          ))}
          {on && (
            <Tip left={x(on)} top={y(on.price) > 44 ? y(on.price) - 40 : y(on.price) + 14}>
              <Tez v={on.price} compact={false} className="font-semibold" /> <span className="opacity-60">{on.name}, {day(on.at)}</span>
            </Tip>
          )}
        </div>
      </div>
      <div className="flex justify-between pl-14 mt-2 text-[11px] text-dim"><span>{day(start)}</span><span>{day(end)}</span></div>
    </div>
  );
}
