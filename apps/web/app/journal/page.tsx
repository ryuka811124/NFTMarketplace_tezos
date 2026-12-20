import type { Metadata } from "next";
import Link from "next/link";
import { ArticleCard } from "@/components/Journal";
import { Empty } from "@/components/ui";
import type { ArticleCard as Card } from "@/lib/api";
import { apiGet } from "@/lib/server";

export const metadata: Metadata = { title: "Journal | Terrastra", description: "Guides, interviews and featured collections from the Terrastra team." };

// Read at every visit: an article can be taken down.
export const dynamic = "force-dynamic";

export default async function Page() {
  const articles = (await apiGet<{ articles: Card[] }>("/v1/articles?limit=50"))?.articles ?? [];
  return (
    <div className="mx-auto max-w-[1480px] px-4 sm:px-6 pt-10">
      <div className="label mb-2">Written by our team</div>
      <h1 className="display text-4xl sm:text-5xl font-bold">Journal</h1>
      <p className="text-muted mt-2 max-w-2xl text-sm">Guides, interviews and featured collections. Coming releases are in the <Link href="/drops" className="text-brand">drops calendar</Link>.</p>
      <div className="mt-8 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">{articles.map((a) => <ArticleCard key={a.slug} a={a} />)}</div>
      {!articles.length && <Empty title="Nothing published yet" />}
    </div>
  );
}
