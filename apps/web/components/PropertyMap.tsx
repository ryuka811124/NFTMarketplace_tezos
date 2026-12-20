"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import CollectionLogo from "@/components/CollectionLogo";
import { Empty, Tez } from "@/components/ui";
import { useCatalog } from "@/lib/catalog";
import { fmtUsd } from "@/lib/data";

/** The part of the world on screen: its centre and width, in degrees. Twice as wide as high. */
interface View { x: number; y: number; w: number }
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const inside = (v: View): View => {
  const w = clamp(v.w, 8, 360);
  return { w, x: clamp(v.x, -180 + w / 2, 180 - w / 2), y: clamp(v.y, -90 + w / 4, 90 - w / 4) };
};

/** Properties on a map. The outlines are Natural Earth's, served by this site. */
export default function PropertyMap() {
  const { collections } = useCatalog();
  const pins = useMemo(() => collections.filter((c) => c.estate?.at), [collections]);
  const [world, setWorld] = useState<{ land: string; borders: string } | null>(null);
  const [moved, setMoved] = useState<View | null>(null);
  const [on, setOn] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; from: View } | null>(null);
  useEffect(() => void fetch("/world.json").then((r) => r.json()).then(setWorld, () => {}), []);

  const fit = useMemo<View>(() => {
    const xs = pins.map((c) => c.estate!.at!.lng), ys = pins.map((c) => -c.estate!.at!.lat);
    if (!xs.length) return { x: 0, y: 0, w: 360 };
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return inside({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: Math.max(30, (x1 - x0) * 1.5, (y1 - y0) * 3) });
  }, [pins]);
  const v = moved ?? fit;
  const zoom = (f: number) => setMoved(inside({ ...v, w: v.w * f }));
  if (!pins.length) return <div className="mt-8"><Empty title="No property has a place on the map yet" /></div>;

  return (
    <div className="mt-6 grid lg:grid-cols-[1fr_320px] gap-4 items-start">
      <div
        className="panel relative overflow-hidden aspect-[2/1] touch-none cursor-grab active:cursor-grabbing select-none"
        role="group"
        aria-label="Map of properties"
        onPointerDown={(e) => (drag.current = { x: e.clientX, y: e.clientY, from: v })}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !e.buttons) return;
          const k = d.from.w / e.currentTarget.clientWidth;
          setMoved(inside({ ...d.from, x: d.from.x - (e.clientX - d.x) * k, y: d.from.y - (e.clientY - d.y) * k }));
        }}
        onPointerUp={() => (drag.current = null)}
      >
        {world && (
          <svg viewBox={`${v.x - v.w / 2} ${v.y - v.w / 4} ${v.w} ${v.w / 2}`} className="absolute inset-0 w-full h-full" aria-hidden>
            <path d={world.land} fill="var(--card-2)" stroke="var(--line-2)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            <path d={world.borders} fill="none" stroke="var(--line-2)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {pins.map((c) => {
          const left = ((c.estate!.at!.lng - v.x) / v.w + 0.5) * 100, top = ((-c.estate!.at!.lat - v.y) / (v.w / 2) + 0.5) * 100;
          if (left < 0 || left > 100 || top < 0 || top > 100) return null;
          return (
            <Link
              key={c.slug}
              href={`/collection/${c.slug}?tab=property`}
              draggable={false}
              aria-label={`${c.name}, ${c.estate!.location}`}
              className="absolute -translate-x-1/2 -translate-y-1/2 p-2"
              style={{ left: `${left}%`, top: `${top}%`, zIndex: on === c.slug ? 2 : 1 }}
              onMouseEnter={() => setOn(c.slug)}
              onMouseLeave={() => setOn(null)}
              onFocus={() => setOn(c.slug)}
              onBlur={() => setOn(null)}
            >
              <span className={`block w-4 h-4 rounded-full bg-brand ring-2 ring-card transition-transform ${on === c.slug ? "scale-150" : ""}`} />
              {on === c.slug && (
                <span className="absolute top-full rounded-lg bg-fg text-bg px-2.5 py-1.5 text-xs whitespace-nowrap pointer-events-none" style={{ left: "50%", transform: `translateX(-${clamp(left, 8, 92)}%)` }}>
                  <b>{c.name}</b><br />{c.estate!.location} · {fmtUsd(c.estate!.valuationUsd)}
                </span>
              )}
            </Link>
          );
        })}
        <div className="absolute right-3 top-3 flex flex-col gap-1.5" onPointerDown={(e) => e.stopPropagation()}>
          <button className="btn btn-soft w-9 h-9 p-0" aria-label="Zoom in" onClick={() => zoom(0.6)}><Plus className="w-4 h-4" /></button>
          <button className="btn btn-soft w-9 h-9 p-0" aria-label="Zoom out" onClick={() => zoom(1.7)}><Minus className="w-4 h-4" /></button>
        </div>
      </div>
      <div className="panel divide-y divide-line">
        {pins.map((c) => (
          <Link key={c.slug} href={`/collection/${c.slug}?tab=property`} className={`flex items-center gap-3 p-3 ${on === c.slug ? "bg-card-2" : ""}`} onMouseEnter={() => setOn(c.slug)} onMouseLeave={() => setOn(null)}>
            <span className="w-11 h-11 rounded-xl overflow-hidden shrink-0"><CollectionLogo c={c} className="w-full h-full" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium truncate">{c.name}</span>
              <span className="block text-[12px] text-dim truncate">{c.estate!.location}</span>
            </span>
            <span className="text-right text-[12px] text-muted"><Tez v={c.floor} className="text-sm text-fg font-medium" /><br />{c.estate!.targetYield}% target</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
