"use client";

import Link from "next/link";
import Artwork from "@/components/Artwork";
import type { ArticleCard as Card } from "@/lib/api";
import { hashStr } from "@/lib/data";
import { articleDay, KINDS } from "@/lib/journal";

const PALETTE = ["#0E1B2C", "#2F86FF", "#F4C98B", "#3FD9A0", "#9C8CFF", "#F3F0EA"];
/** The article's picture, or a generated one. */
export const Cover = ({ a, w, className = "" }: { a: { slug: string; cover: string }; w: number; className?: string }) => <Artwork w={w} style="strata" seed={hashStr(a.slug)} photo={a.cover} palette={PALETTE} className={className} />;

export function ArticleCard({ a }: { a: Card }) {
  return (
    <Link href={`/journal/${a.slug}`} className="group panel overflow-hidden flex flex-col hover:border-line-2 transition-colors">
      <div className="relative aspect-[16/9] overflow-hidden bg-card-2"><Cover a={a} w={480} className="w-full h-full group-hover:scale-[1.03] transition-transform duration-700" /></div>
      <div className="p-5 flex-1">
        <div className="text-[12px] text-dim">{KINDS[a.kind]} · {articleDay(a.publishedAt)}</div>
        <h3 className="font-semibold text-lg leading-snug mt-1.5 group-hover:text-brand">{a.title}</h3>
        <p className="text-sm text-muted mt-2">{a.summary}</p>
      </div>
    </Link>
  );
}
