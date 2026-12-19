"use client";

import { useState } from "react";
import { Copy, Globe } from "lucide-react";
import ActivityTable from "@/components/ActivityTable";
import { CollectionCard, ItemCard } from "@/components/Cards";
import { ProfilePicture } from "@/components/ProfilePicture";
import { ArtistTab } from "@/components/Artist";
import { Badges } from "@/components/Play";
import { ReportButton, ReputationPanel } from "@/components/Trust";
import { CardSkeletons, Empty, Verified } from "@/components/ui";
import type { ArtistFigures, Profile } from "@/lib/api";
import { useCatalog } from "@/lib/catalog";
import { shortAddr } from "@/lib/data";
import { useStore } from "@/lib/store";
import { useApi } from "@/lib/use-api";
import { useItemPages } from "@/lib/use-pages";

type Tab = "collected" | "created" | "collections" | "activity";

/** The public page of any address. */
export default function AccountView({ profile }: { profile: Profile }) {
  const { address } = profile;
  const store = useStore();
  const { collections } = useCatalog();
  const [tab, setTab] = useState<Tab>("collected");
  const held = useItemPages(`/v1/accounts/${address}/items?limit=40&sort=id`);
  const artist = useApi<ArtistFigures>(`/v1/accounts/${address}/artist`).data;
  const maker = !!artist && (artist.works > 0 || artist.exhibitions.length > 0);
  const created = collections.filter((c) => c.creatorAddr === address);
  // Demo creators have no saved profile; their name is on their collections.
  const name = profile.displayName ?? created[0]?.creator ?? shortAddr(address);
  const grid = "grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4";

  return (
    <div>
      <div className="h-44 sm:h-56 relative overflow-hidden">
        <div className="absolute inset-0 glow-brand" />
        <div className="absolute inset-0 grid-bg" />
      </div>
      <div className="mx-auto max-w-[1480px] px-4 sm:px-6 -mt-16 relative">
        <div className="flex items-end gap-5">
          <ProfilePicture address={address} url={profile.avatarUrl} size={120} className="ring-4! ring-bg! shadow-2xl" />
          <div className="pb-2 min-w-0">
            <h1 className="display text-3xl sm:text-4xl font-bold flex items-center gap-2"><span className="truncate">{name}</span> {profile.verified && <Verified className="w-6 h-6" />}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-[13px] text-muted">
              <button
                className="inline-flex items-center gap-1 hover:text-fg num"
                onClick={() => {
                  navigator.clipboard?.writeText(address).catch(() => {});
                  store.toast({ title: "Address copied", tone: "info" });
                }}
              >
                {shortAddr(address)} <Copy className="w-3 h-3" />
              </button>
              {profile.links.website?.startsWith("https://") && (
                <a href={profile.links.website} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 hover:text-fg">
                  <Globe className="w-3.5 h-3.5" /> {new URL(profile.links.website).hostname}
                </a>
              )}
              {store.wallet?.address !== address && <ReportButton target={{ address }} name={name} />}
            </div>
          </div>
        </div>
        {profile.bio && <p className="mt-5 max-w-2xl text-muted">{profile.bio}</p>}
        <Badges address={address} />
        <ReputationPanel address={address} />

        <div className="mt-8 flex gap-6 border-b border-line overflow-x-auto no-scrollbar">
          {(["collected", ...(maker ? ["created"] : []), "collections", "activity"] as Tab[]).map((t) => (
            <button key={t} className="tab capitalize shrink-0" data-on={tab === t} onClick={() => setTab(t)}>
              {t}
              {t !== "activity" && <span className="num text-dim ml-1">{t === "collected" ? held.total : t === "created" ? artist!.works : created.length}</span>}
            </button>
          ))}
        </div>

        <div className="pt-6">
          {tab === "collected" &&
            (held.first ? (
              <CardSkeletons n={10} className={grid} />
            ) : held.items.length === 0 ? (
              <Empty title={held.error ? "Items could not load" : "Nothing collected yet"} />
            ) : (
              <>
                <div className={grid}>{held.items.map((it) => <ItemCard key={it.key} item={it} />)}</div>
                {held.hasMore && (
                  <button className="btn btn-soft mt-6 mx-auto block" disabled={held.busy} onClick={held.more}>
                    {held.busy ? "Loading…" : "Show more"}
                  </button>
                )}
              </>
            ))}
          {tab === "created" && artist && <ArtistTab address={address} figures={artist} />}
          {tab === "collections" &&
            (created.length === 0 ? (
              <Empty title="No collections from this address" />
            ) : (
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">{created.map((c) => <CollectionCard key={c.slug} c={c} />)}</div>
            ))}
          {tab === "activity" && <ActivityTable address={address} />}
        </div>
      </div>
    </div>
  );
}
