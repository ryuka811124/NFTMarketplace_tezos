"use client";

import { CollectionCard, ItemCard } from "@/components/Cards";
import { useCollection, useItems } from "@/lib/catalog";

/** An item inside an article. Nothing if it does not exist. */
export default function ItemEmbed({ slug, id }: { slug: string; id: number }) {
  const { items } = useItems([`${slug}:${id}`]);
  return items[0] ? <div className="max-w-xs text-fg text-base leading-normal"><ItemCard item={items[0]} /></div> : null;
}

export function CollectionEmbed({ slug }: { slug: string }) {
  const c = useCollection(slug);
  return c ? <div className="max-w-sm text-fg text-base leading-normal"><CollectionCard c={c} /></div> : null;
}
