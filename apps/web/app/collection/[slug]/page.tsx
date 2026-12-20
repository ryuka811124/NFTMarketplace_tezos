import type { Metadata } from "next";
import { notFound } from "next/navigation";
import CollectionView from "@/components/CollectionView";
import type { Collection } from "@/lib/data";
import { apiGet } from "@/lib/server";

type Props = { params: Promise<{ slug: string }> };

const load = async ({ params }: Props) => {
  const { slug } = await params;
  return apiGet<{ collection: Collection }>(`/v1/collections/${encodeURIComponent(slug)}`);
};

export async function generateMetadata(props: Props): Promise<Metadata> {
  const found = await load(props).catch(() => null);
  if (!found) return {};
  const c = found.collection;
  return { title: `${c.name} by ${c.creator} | Terrastra`, description: c.description };
}

export default async function Page(props: Props) {
  const found = await load(props);
  if (!found) notFound();
  return <CollectionView initial={found.collection} />;
}
