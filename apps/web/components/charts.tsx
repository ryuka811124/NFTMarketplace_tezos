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

export interface Line {
  name: string;
  color: string;
  points: { day: string; v: number }[];
  /** A value that holds until the next one, such as an appraisal. */
  step?: boolean;
}

/** Lines over time on one scale, with a legend and the values under the pointer. */
export function TimeLines({ lines, fmt, height = 240, label }: { lines: Line[]; fmt: (v: number) => string; height?: number; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  const all = lines.flatMap((l) => l.points);
  const t = (day: string) => Date.parse(day);
  const x0 = Math.min(...all.map((p) => t(p.day))), x1 = Math.max(...all.map((p) => t(p.day)));
  const lo = Math.min(...all.map((p) => p.v)), hi = Math.max(...all.map((p) => p.v));
  const pad = (hi - lo || hi || 1) * 0.12;
  const x = (ms: number) => ((ms - x0) / (x1 - x0 || 1)) * 100;
  const y = (v: number) => ((hi + pad - v) / (hi - lo + 2 * pad)) * 100;
  const path = (l: Line) => {
    let d = "";
    l.points.forEach((p, i) => {
      const [px, py] = [x(t(p.day)).toFixed(2), y(p.v).toFixed(2)];
      d += !i ? `M${px} ${py}` : l.step ? `H${px}V${py}` : `L${px} ${py}`;
    });
    return l.step ? `${d}H100` : d;
  };
  const value = (l: Line, ms: number) => l.points.findLast((p) => t(p.day) <= ms);
  const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  return (
    <div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted mb-4">
        {lines.map((l) => <span key={l.name} className="inline-flex items-center gap-2"><span className="w-4 h-0.5 rounded" style={{ background: l.color }} /> {l.name}</span>)}
      </div>
      <div className="relative pl-16" role="img" aria-label={label}>
        <div
          className="relative"
          style={{ height }}
          onMouseLeave={() => setAt(null)}
          onMouseMove={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            setAt(x0 + Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)) * (x1 - x0));
          }}
        >
          {[0, 0.5, 1].map((f) => {
            const v = lo + (hi - lo) * f;
            return <div key={f} className="absolute inset-x-0 h-px bg-line" style={{ top: `${y(v)}%` }}><span className="absolute -left-16 w-14 -top-2 text-right text-[11px] text-dim num">{fmt(v)}</span></div>;
          })}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full overflow-visible">
            {lines.map((l) => <path key={l.name} d={path(l)} fill="none" stroke={l.color} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />)}
          </svg>
          {at != null && (
            <>
              <div className="absolute inset-y-0 w-px bg-line-2" style={{ left: `${x(at)}%` }} />
              {lines.map((l) => {
                const p = value(l, at);
                return p && <span key={l.name} className="absolute w-2.5 h-2.5 -ml-[5px] -mt-[5px] rounded-full ring-2 ring-card" style={{ left: `${x(at)}%`, top: `${y(p.v)}%`, background: l.color }} />;
              })}
              <Tip left={x(at)} top={-8}>
                <div className="opacity-60">{day(at)}</div>
                {lines.map((l) => {
                  const p = value(l, at);
                  return p && <div key={l.name} className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full" style={{ background: l.color }} /> {l.name} <b className="num">{fmt(p.v)}</b></div>;
                })}
              </Tip>
            </>
          )}
        </div>
        <div className="flex justify-between mt-2 text-[11px] text-dim"><span>{day(x0)}</span><span>{day(x1)}</span></div>
      </div>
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
