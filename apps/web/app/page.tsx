import HomeView from "@/components/home/HomeView";
import type { Drop, Item } from "@/lib/data";
import { apiTry } from "@/lib/server";

export default async function Page() {
  const [picks, drops] = await Promise.all([apiTry<{ items: Item[] }>("/v1/highlights?per=4"), apiTry<{ drops: Drop[] }>("/v1/drops")]);
  return <HomeView picks={picks} drops={drops} />;
}
