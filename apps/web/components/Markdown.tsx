// Shows the journal's text. It knows a few marks and builds React elements
// from them, so nothing in an article can become HTML or run.

import Link from "next/link";
import type { ReactNode } from "react";
import ItemEmbed, { CollectionEmbed } from "@/components/Embeds";

const INLINE = /\*\*(.+?)\*\*|\*(.+?)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    out.push(text.slice(at, m.index));
    at = m.index + m[0].length;
    const [all, bold, italic, label, href] = m;
    const key = m.index;
    if (bold) out.push(<strong key={key}>{bold}</strong>);
    else if (italic) out.push(<em key={key}>{italic}</em>);
    else if (/^\/(?![/\\])/.test(href)) out.push(<Link key={key} href={href} className="text-brand underline underline-offset-4">{label}</Link>);
    else if (/^https:\/\//.test(href)) out.push(<a key={key} href={href} target="_blank" rel="noopener noreferrer" className="text-brand underline underline-offset-4">{label}</a>);
    else out.push(all);
  }
  out.push(text.slice(at));
  return out;
}

function block(b: string, key: number): ReactNode {
  const text = b.trim();
  const item = text.match(/^\/item\/([a-z0-9-]+)\/(\d+)$/);
  if (item) return <ItemEmbed key={key} slug={item[1]} id={Number(item[2])} />;
  const collection = text.match(/^\/collection\/([a-z0-9-]+)$/);
  if (collection) return <CollectionEmbed key={key} slug={collection[1]} />;
  if (text.startsWith("### ")) return <h3 key={key} className="font-semibold text-xl pt-2">{inline(text.slice(4))}</h3>;
  if (text.startsWith("## ")) return <h2 key={key} className="display text-2xl sm:text-3xl font-bold pt-4">{inline(text.slice(3))}</h2>;
  const lines = text.split("\n");
  if (lines.every((l) => l.startsWith("> "))) return <blockquote key={key} className="border-l-2 border-brand pl-5 text-lg text-fg">{inline(lines.map((l) => l.slice(2)).join(" "))}</blockquote>;
  if (lines.every((l) => /^[-*] /.test(l))) return <ul key={key} className="list-disc pl-5 space-y-1.5">{lines.map((l, i) => <li key={i}>{inline(l.slice(2))}</li>)}</ul>;
  if (lines.every((l) => /^\d+\. /.test(l))) return <ol key={key} className="list-decimal pl-5 space-y-1.5">{lines.map((l, i) => <li key={i}>{inline(l.replace(/^\d+\. /, ""))}</li>)}</ol>;
  return <p key={key}>{inline(lines.join(" "))}</p>;
}

export default function Markdown({ text }: { text: string }) {
  return <div className="space-y-5 text-[17px] leading-[1.75] text-muted [&_strong]:text-fg [&_h2]:text-fg [&_h3]:text-fg">{text.replace(/\r/g, "").split(/\n{2,}/).filter((b) => b.trim()).map(block)}</div>;
}
