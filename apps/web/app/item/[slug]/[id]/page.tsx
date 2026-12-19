import type { Metadata } from "next";
import { notFound } from "next/navigation";
import ItemView from "@/components/ItemView";
import type { ItemDetail } from "@/lib/api";
import { apiGet } from "@/lib/server";

type Props = { params: Promise<{ slug: string; id: string }> };

const load = async ({ params }: Props) => {
  const { slug, id } = await params;
  return apiGet<ItemDetail>(`/v1/items/${encodeURIComponent(slug)}/${encodeURIComponent(id)}`, 5);
};

export async function generateMetadata(props: Props): Promise<Metadata> {
  const found = await load(props).catch(() => null);
  return found ? { title: `${found.item.name} | Terrastra` } : {};
}

export default async function Page(props: Props) {
  const found = await load(props);
  if (!found) notFound();
  return <ItemView key={found.item.key} initial={found} />;
}
