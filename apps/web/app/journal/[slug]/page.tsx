import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Cover } from "@/components/Journal";
import Markdown from "@/components/Markdown";
import type { Article } from "@/lib/api";
import { articleDay, KINDS } from "@/lib/journal";
import { apiGet } from "@/lib/server";

type Props = { params: Promise<{ slug: string }> };
const load = async ({ params }: Props) => (await apiGet<{ article: Article }>(`/v1/articles/${encodeURIComponent((await params).slug)}`))?.article;

export async function generateMetadata(props: Props): Promise<Metadata> {
  const a = await load(props).catch(() => null);
  return a ? { title: `${a.title} | Terrastra`, description: a.summary } : {};
}

export default async function Page(props: Props) {
  const a = await load(props);
  if (!a) notFound();
  return (
    <article className="mx-auto max-w-3xl px-4 sm:px-6 pt-10">
      <Link href="/journal" className="text-sm text-muted hover:text-fg">Journal</Link>
      <h1 className="display text-4xl sm:text-5xl font-bold mt-4 leading-[1.08]">{a.title}</h1>
      {a.summary && <p className="text-lg text-muted mt-4">{a.summary}</p>}
      <div className="mt-5 text-[13px] text-dim">{KINDS[a.kind]} by {a.author} · {articleDay(a.publishedAt)}</div>
      <div className="relative mt-8 aspect-[2/1] rounded-3xl overflow-hidden bg-card-2"><Cover a={a} w={1000} className="w-full h-full" /></div>
      <div className="mt-10"><Markdown text={a.body} /></div>
    </article>
  );
}
