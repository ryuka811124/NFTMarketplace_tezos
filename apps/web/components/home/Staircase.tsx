"use client";

import Link from "next/link";
import Artwork from "@/components/Artwork";
import { Tez, Usd } from "@/components/ui";
import { CATEGORY_META, type Category, type Collection, type Item } from "@/lib/data";

const STEPS = 7;

export interface Tile {
  c: Collection;
  it: Item;
  /** One line on what the token is for. */
  use: string;
}

const useOf = (c: Collection, it: Item) =>
  c.estate
    ? `${c.estate.targetYield}% target yield · ${c.estate.distributions.split(",")[0].toLowerCase()} payouts`
    : c.game
      ? `Playable · ${c.game.game}`
      : `${it.traits[0]?.value ?? "Original"} · ${c.royalty}% royalty`;

/** The busiest collections, categories taking turns, each with one listed token. */
export function stairTiles(collections: Collection[], items: Item[]): Tile[] {
  const first = new Map<string, Item>();
  for (const it of items) if (!first.has(it.slug)) first.set(it.slug, it);
  const queues = (["games", "art", "estate"] as Category[]).map((cat) => collections.filter((c) => c.category === cat && first.has(c.slug)));
  const out: Tile[] = [];
  for (let i = 0; out.length < STEPS && queues.some((q) => q.length); i++) {
    const c = queues[i % queues.length].shift();
    if (c) out.push({ c, it: first.get(c.slug)!, use: useOf(c, first.get(c.slug)!) });
  }
  return out;
}

// Bottom-left to top-right.
export default function Staircase({ tiles }: { tiles: Tile[] }) {
  const n = tiles.length;

  return (
    <div className="relative h-[520px] sm:h-[560px] xl:h-[590px] [--tw:250px] [--th:84px] sm:[--tw:272px]">
      {/* light rail along the stair */}
      <div aria-hidden className="absolute left-[calc(var(--th)*0.5)] bottom-[calc(var(--th)*0.5)] right-[calc(var(--tw)*0.5)] top-[calc(var(--th)*0.5)] pointer-events-none">
        <svg className="w-full h-full overflow-visible" preserveAspectRatio="none" viewBox="0 0 100 100">
          <defs>
            <linearGradient id="stair-rail" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0" stopColor="var(--brand-deep)" stopOpacity="0" />
              <stop offset="0.5" stopColor="var(--brand)" stopOpacity="0.55" />
              <stop offset="1" stopColor="var(--brand-2)" stopOpacity="0.9" />
            </linearGradient>
          </defs>
          <line x1="0" y1="100" x2="100" y2="0" stroke="url(#stair-rail)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>

      {tiles.map(({ use, c, it }, i) => {
        const f = n > 1 ? i / (n - 1) : 0.5;
        const meta = CATEGORY_META[c.category];
        return (
          <Link
            key={c.slug}
            href={`/item/${c.slug}/${it.id}`}
            className="stair-tile group absolute flex items-stretch overflow-hidden rounded-xl border border-line-2 bg-card/80 backdrop-blur-md w-[var(--tw)] h-[var(--th)] outline-none"
            style={{
              left: `calc((100% - var(--tw)) * ${f})`,
              bottom: `calc((100% - var(--th)) * ${f})`,
              ["--z" as string]: 10 + i,
              transformOrigin: `${f * 100}% ${100 - f * 100}%`,
            }}
            aria-label={`${c.name} ${it.name}: ${use}`}
          >
            <span className="relative h-full aspect-square overflow-hidden shrink-0">
              <Artwork w={140} eager style={c.style} seed={it.seed} photo={it.photo} palette={c.palette} className="stair-img w-full h-full" />
            </span>
            <span className="flex-1 min-w-0 px-3 py-1.5 flex flex-col justify-center gap-px">
              <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-dim stair-txt">
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: meta.color }} />
                {meta.short}
              </span>
              <span className="text-[13px] font-semibold truncate leading-[1.2] stair-txt group-hover:text-fg">{c.name}</span>
              <span className="flex items-baseline gap-1.5 leading-[1.2]">
                <Tez v={it.price} className="text-[13px] font-semibold text-fg" />
                <span className="text-[10.5px] text-dim num"><Usd v={it.price} /></span>
              </span>
              <span className="text-[10.5px] text-muted truncate leading-[1.25]">{use}</span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}
