import HomeView from "@/components/home/HomeView";
import type { ArticleCard } from "@/lib/api";
import type { Drop, Item } from "@/lib/data";
import { apiTry } from "@/lib/server";

export default async function Page() {
  const [picks, drops, journal] = await Promise.all([apiTry<{ items: Item[] }>("/v1/highlights?per=4"), apiTry<{ drops: Drop[] }>("/v1/drops"), apiTry<{ articles: ArticleCard[] }>("/v1/articles?limit=3")]);
  return <HomeView picks={picks} drops={drops} articles={journal?.articles ?? []} />;
}
