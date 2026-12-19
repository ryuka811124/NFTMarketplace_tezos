"use client";

import Link from "next/link";
import { useState } from "react";
import { OwnerChip } from "@/components/Cards";
import { AddCollection, Investors, RentDesk } from "@/components/AdminProperty";
import { JournalDesk, KeysDesk, QuestsDesk, SetsDesk } from "@/components/AdminWorlds";
import { REASONS } from "@/components/Trust";
import { Empty, Tez } from "@/components/ui";
import { api, type AdminCase, type FlaggedSale, type Me, type ModAction, type Target } from "@/lib/api";
import { fmtUsd, shortAddr } from "@/lib/data";
import { useStore } from "@/lib/store";
import { invalidate, useApi } from "@/lib/use-api";

const TABS = { cases: "Reports and requests", investors: "Investors", rent: "Rent", add: "Add a collection", journal: "Journal", sets: "Sets", quests: "Quests", keys: "Partner keys", flags: "Suspicious sales", act: "Act on something", blocked: "Blocked addresses", log: "Decisions" };
type Tab = keyof typeof TABS;

const ACTION: Record<ModAction, string> = {
  verify: "Give the badge",
  unverify: "Take the badge away",
  delist: "Show, but not for sale",
  hide: "Hide everywhere",
  restore: "Show and sell again",
  block_file: "Block its file",
  unblock_file: "Unblock its file",
  ban: "Ban the address",
  unban: "Lift the ban",
};

const day = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Run a decision, say how it went, and reload everything it may have changed. */
export function useDecide() {
  const { toast } = useStore();
  return async (job: () => Promise<unknown>, done: string) => {
    try {
      await job();
      toast({ title: done, tone: "ok" });
      invalidate();
      return true;
    } catch (err) {
      toast({ title: "Not done", body: err instanceof Error ? err.message : undefined, tone: "warn" });
      return false;
    }
  };
}

export default function AdminView() {
  const store = useStore();
  const signedIn = !!store.wallet?.signedIn;
  const { data: me, loading } = useApi<Me>(signedIn ? "/v1/me" : null);
  const [tab, setTab] = useState<Tab>("cases");
  if (!store.hydrated || loading) return <div className="min-h-[60vh]" />;
  if (!signedIn || !me?.admin)
    return (
      <div className="mx-auto max-w-3xl px-4 pt-16">
        <Empty
          title="For the Terrastra team"
          body={signedIn ? "This wallet is not on the list of admins." : "Sign in with an admin wallet."}
          action={signedIn ? undefined : <button className="btn btn-primary" onClick={() => store.requireSignIn(() => {})}>Sign in</button>}
        />
      </div>
    );
  return (
    <div className="mx-auto max-w-[1200px] px-4 sm:px-6 pt-10">
      <h1 className="display text-4xl sm:text-5xl font-bold">Admin</h1>
      <div className="mt-8 flex flex-wrap gap-x-6 border-b border-line">
        {(Object.keys(TABS) as Tab[]).map((t) => <button key={t} className="tab shrink-0" data-on={tab === t} onClick={() => setTab(t)}>{TABS[t]}</button>)}
      </div>
      <div className="pt-6">
        {tab === "cases" && <Cases />}
        {tab === "investors" && <Investors />}
        {tab === "rent" && <RentDesk />}
        {tab === "add" && <AddCollection />}
        {tab === "journal" && <JournalDesk />}
        {tab === "sets" && <SetsDesk />}
        {tab === "quests" && <QuestsDesk />}
        {tab === "keys" && <KeysDesk />}
        {tab === "flags" && <Flags />}
        {tab === "act" && <Act />}
        {tab === "blocked" && <Blocked />}
        {tab === "log" && <Log />}
      </div>
    </div>
  );
}

function Cases() {
  const [status, setStatus] = useState<"open" | "upheld" | "rejected">("open");
  const { data } = useApi<{ cases: AdminCase[] }>(`/v1/admin/cases?status=${status}`, { every: 30_000 });
  return (
    <>
      <div className="flex gap-2 mb-5">
        {(["open", "upheld", "rejected"] as const).map((s) => <button key={s} className="chip capitalize" data-on={s === status} onClick={() => setStatus(s)}>{s}</button>)}
      </div>
      {!data ? <div className="panel h-40 animate-pulse" /> : !data.cases.length ? <Empty title={status === "open" ? "Nothing is waiting" : "Nothing here"} /> : (
        <div className="space-y-4">{data.cases.map((c) => <CaseCard key={c.id} c={c} />)}</div>
      )}
    </>
  );
}

function CaseCard({ c }: { c: AdminCase }) {
  const decide = useDecide();
  const [note, setNote] = useState("");
  const [actions, setActions] = useState<ModAction[]>([]);
  const choices: ModAction[] = c.kind !== "report" ? [] : c.target.address ? ["ban"] : c.target.tokenId == null ? ["delist", "hide", "unverify"] : ["delist", "hide", "block_file"];
  const close = (decision: "upheld" | "rejected") => decide(() => api.adminClose(c.id, { decision, actions: decision === "upheld" ? actions : [], note }), "Case closed");
  return (
    <div className="panel p-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-semibold">{REASONS[c.reason] ?? c.reason}</span>
        {c.about ? <Link href={c.about.href} className="text-brand break-all">{c.about.name}</Link> : c.kind === "issuer" ? <span>{String(c.data?.name ?? "")}</span> : <span className="text-muted">no longer there</span>}
        {c.others > 0 && <span className="text-sand text-[13px]">{c.others} more {c.others === 1 ? "report" : "reports"} about this</span>}
      </div>
      <div className="mt-1 text-[13px] text-muted flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-2">From <OwnerChip addr={c.openedBy} /></span>
        <span>{day(c.createdAt)}</span>
        {c.about?.creator && <span className="inline-flex items-center gap-2">Creator <OwnerChip addr={c.about.creator} /></span>}
      </div>
      {c.data && (
        <dl className="mt-3 grid grid-cols-2 sm:grid-cols-5 gap-4 text-sm">
          {[["Address", c.data.address], ["SPV", c.data.spv], ["Valuation", fmtUsd(Number(c.data.valuationUsd))], ["Units", Number(c.data.units).toLocaleString("en-US")], ["Target yield", `${c.data.yieldPct}%`]].map(([k, v]) => <div key={k}><dt className="label">{k}</dt><dd className="mt-1 break-words">{v}</dd></div>)}
        </dl>
      )}
      {c.details && <p className="mt-3 text-sm whitespace-pre-line break-words">{c.details}</p>}
      {/* Written by strangers: shown in full, never opened with our address. */}
      {c.links.map((l) => <a key={l} href={l} target="_blank" rel="noopener noreferrer nofollow ugc" className="mt-2 block text-[13px] text-brand break-all">{l}</a>)}
      {c.status === "open" ? (
        <div className="mt-4 pt-4 border-t border-line">
          {choices.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-3">
              {choices.map((a) => <button key={a} className="chip" data-on={actions.includes(a)} aria-pressed={actions.includes(a)} onClick={() => setActions(actions.includes(a) ? actions.filter((x) => x !== a) : [...actions, a])}>{ACTION[a]}</button>)}
            </div>
          )}
          <div className="flex flex-col sm:flex-row gap-2">
            <input className="input flex-1" maxLength={2000} placeholder="Note (the person who asked sees it for badge requests and new properties)" aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="btn btn-ghost" onClick={() => close("rejected")}>{c.kind === "report" ? "No action" : "Turn down"}</button>
            <button className="btn btn-primary" disabled={c.kind === "report" && !actions.length} onClick={() => close("upheld")}>{c.kind === "verify" ? "Give the badge" : c.kind === "issuer" ? "Accept" : "Uphold"}</button>
          </div>
        </div>
      ) : (
        <div className="mt-3 text-[13px] text-muted">Closed by {shortAddr(c.closedBy ?? "")}{c.note ? `: ${c.note}` : ""}</div>
      )}
    </div>
  );
}

const FLAG: Record<string, string> = {
  self_trade: "Bought from itself",
  round_trip: "Came back to its seller",
  same_wallets: "The same two wallets, again and again",
  same_funder: "Both wallets have the same source of tez",
  far_above_floor: "Far above the floor",
};

function Flags() {
  const rows = useApi<{ flags: FlaggedSale[] }>("/v1/admin/flags", { every: 60_000 }).data?.flags;
  const decide = useDecide();
  if (!rows) return <div className="panel h-40 animate-pulse" />;
  if (!rows.length) return <Empty title="No suspicious sales" body="Sales of on-chain collections are checked every minute." />;
  return (
    <div className="panel overflow-x-auto">
      <table className="w-full text-sm min-w-[860px]">
        <thead><tr className="text-left text-[12px] text-muted">{["Item", "Price", "From", "To", "Why", "Volume"].map((h) => <th key={h} className="font-medium px-4 py-3">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.id} className="border-t border-line">
              <td className="px-4 py-3"><Link href={`/item/${f.slug}/${f.tokenId}`} className="hover:text-brand">{f.name}</Link><div className="text-[12px] text-dim">{day(f.at)}</div></td>
              <td className="px-4 py-3"><Tez v={f.price * f.amount} compact={false} /></td>
              <td className="px-4 py-3"><OwnerChip addr={f.from} /></td>
              <td className="px-4 py-3"><OwnerChip addr={f.to} /></td>
              <td className="px-4 py-3">{FLAG[f.flag] ?? f.flag}</td>
              <td className="px-4 py-3 whitespace-nowrap">
                <span className={f.excluded ? "text-sand" : ""}>{f.excluded ? "Not counted" : "Counted"}</span>
                <button className="ml-3 text-brand" onClick={() => decide(() => api.adminFlag(f.id, !f.excluded), "Volume corrected")}>{f.excluded ? "Count it" : "Do not count"}</button>
                {!f.reviewedBy && <button className="ml-3 text-muted hover:text-fg" onClick={() => decide(() => api.adminFlag(f.id, f.excluded), "Marked as checked")}>Looks right</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A link from the site, or an address, as the target of a decision. */
export function parseTarget(text: string): Target | null {
  const path = text.trim().replace(/^https?:\/\/[^/]+/, "").replace(/[?#].*$/, "");
  const item = path.match(/^\/?item\/([^/]+)\/(\d+)$/);
  if (item) return { slug: decodeURIComponent(item[1]), tokenId: Number(item[2]) };
  const collection = path.match(/^\/?collection\/([^/]+)$/);
  if (collection) return { slug: decodeURIComponent(collection[1]) };
  const address = path.match(/(?:^|\/)((?:tz[1-4]|KT1)[1-9A-HJ-NP-Za-km-z]{33})$/);
  return address ? { address: address[1] } : null;
}

function Act() {
  const decide = useDecide();
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const target = parseTarget(text);
  const actions: ModAction[] = !target ? [] : "address" in target ? ["verify", "unverify", "ban", "unban"] : target.tokenId == null ? ["verify", "unverify", "delist", "hide", "restore"] : ["delist", "hide", "restore", "block_file", "unblock_file"];
  return (
    <div className="panel p-6 max-w-2xl">
      <label className="block">
        <span className="label">Link to an item, a collection or a profile, or an address</span>
        <input className="input mt-2" value={text} onChange={(e) => setText(e.target.value)} placeholder="https://…/item/glass-bodies/12" />
      </label>
      <label className="block mt-4">
        <span className="label">Reason, for the log</span>
        <input className="input mt-2" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {text && !target && <p className="mt-4 text-sm text-rose">This is not a link to something here, or an address.</p>}
      <div className="mt-5 flex flex-wrap gap-2">
        {actions.map((a) => <button key={a} className="btn btn-soft" disabled={!note.trim()} onClick={() => decide(() => api.adminAct(a, target!, note.trim()), ACTION[a])}>{ACTION[a]}</button>)}
      </div>
      {target && !note.trim() && <p className="mt-3 text-[13px] text-muted">Give a reason first.</p>}
    </div>
  );
}

function Blocked() {
  const rows = useApi<{ blocked: { address: string; source: string; reason: string; createdAt: string }[] }>("/v1/admin/blocked").data?.blocked;
  const decide = useDecide();
  if (!rows) return <div className="panel h-40 animate-pulse" />;
  if (!rows.length) return <Empty title="No address is blocked" body="Ban one under Act on something. Addresses on sanctions lists are added once a day." />;
  return (
    <div className="panel divide-y divide-line">
      {rows.map((b) => (
        <div key={b.address} className="px-5 py-3 flex flex-wrap items-center gap-4 text-sm">
          <OwnerChip addr={b.address} />
          <span className="text-muted flex-1">{b.reason || "No reason given"}, {day(b.createdAt)}</span>
          {b.source === "admin" ? <button className="text-brand" onClick={() => decide(() => api.adminAct("unban", { address: b.address }, "Lifted from the list"), ACTION.unban)}>{ACTION.unban}</button> : <span className="text-dim">Sanctions list</span>}
        </div>
      ))}
    </div>
  );
}

const LOGGED: Record<string, string> = {
  count_sale: "Count a sale",
  exclude_sale: "Leave a sale out",
  approve_investor: "Approve an investor",
  reject_investor: "Turn an investor down",
  add_collection: "Add a collection",
  publish_article: "Publish an article",
  save_article: "Save a draft",
  remove_article: "Remove an article",
  save_set: "Save a set",
  remove_set: "Remove a set",
  save_quest: "Save a quest",
  remove_quest: "Remove a quest",
  key_rights: "Change a key's rights",
};

function Log() {
  const rows = useApi<{ log: { id: number; admin: string; action: string; target: string; note: string; createdAt: string }[] }>("/v1/admin/log").data?.log;
  if (!rows) return <div className="panel h-40 animate-pulse" />;
  if (!rows.length) return <Empty title="No decisions yet" />;
  return (
    <div className="panel divide-y divide-line text-sm">
      {rows.map((l) => (
        <div key={l.id} className="px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-muted num w-44">{day(l.createdAt)}</span>
          <span className="font-medium">{ACTION[l.action as ModAction] ?? LOGGED[l.action] ?? l.action}</span>
          <span className="num break-all">{l.target}</span>
          <span className="text-muted flex-1">{l.note}</span>
          <OwnerChip addr={l.admin} />
        </div>
      ))}
    </div>
  );
}
