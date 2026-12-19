"use client";

// The admin tabs for the journal, sets, quests and partner keys.

import Link from "next/link";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useDecide } from "@/components/AdminView";
import { OwnerChip } from "@/components/Cards";
import Markdown from "@/components/Markdown";
import { Empty } from "@/components/ui";
import { api, type AdminKey, type Article, type ArticleCard, type ItemSet, type QuestInput, type QuestStep, type SetPiece } from "@/lib/api";
import { useCatalog } from "@/lib/catalog";
import { articleDay, KINDS } from "@/lib/journal";
import { useApi } from "@/lib/use-api";

const Field = ({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) => <label className={`block ${className}`}><span className="label">{label}</span>{children}</label>;
const slugOf = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

function Remove({ name, act }: { name: string; act: () => Promise<unknown> }) {
  const decide = useDecide();
  const [sure, setSure] = useState(false);
  return sure ? (
    <button className="text-[13px] text-rose" onBlur={() => setSure(false)} onClick={() => decide(act, `${name} removed`)}>Remove for good</button>
  ) : (
    <button className="text-dim hover:text-rose" aria-label={`Remove ${name}`} onClick={() => setSure(true)}><Trash2 className="w-4 h-4" /></button>
  );
}

/* --------------------------------------------------------------- Journal */

const BLANK = { slug: "", kind: "feature" as Article["kind"], title: "", summary: "", body: "", cover: "", author: "", collections: "" };

export function JournalDesk() {
  const rows = useApi<{ articles: ArticleCard[] }>("/v1/admin/articles").data?.articles;
  const decide = useDecide();
  const [f, setF] = useState<(typeof BLANK & { publishedAt: string | null; saved: boolean }) | null>(null);
  const edit = (slug: string) => decide(async () => {
    const { article: a } = await api.article(slug);
    setF({ ...a, collections: a.collections.join(", "), saved: true });
  }, "Opened");
  if (f) {
    const set = (k: keyof typeof BLANK) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
    const slug = f.slug || slugOf(f.title);
    const ready = slug && f.title.trim().length > 2 && f.body.trim() && f.author.trim().length > 1;
    const save = async (publishedAt: string | null, done: string) => {
      const { saved: _s, slug: _n, ...rest } = f;
      if (await decide(() => api.articleSave(slug, { ...rest, publishedAt, collections: f.collections.split(",").map((x) => x.trim()).filter(Boolean) }), done)) setF(null);
    };
    return (
      <div className="grid lg:grid-cols-2 gap-6 items-start">
        <div className="space-y-4">
          <Field label="Title"><input className="input mt-2" maxLength={140} value={f.title} onChange={set("title")} /></Field>
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="Kind"><select className="input mt-2" value={f.kind} onChange={set("kind")}>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Author"><input className="input mt-2" maxLength={80} value={f.author} onChange={set("author")} /></Field>
            <Field label="Short name in the address"><input className="input mt-2" disabled={f.saved} value={slug} onChange={set("slug")} /></Field>
            <Field label="Picture"><input className="input mt-2" placeholder="Photo number or ipfs://…" value={f.cover} onChange={set("cover")} /></Field>
          </div>
          <Field label="Summary"><input className="input mt-2" maxLength={300} value={f.summary} onChange={set("summary")} /></Field>
          <Field label="Collections it is about (short names)"><input className="input mt-2" placeholder="azure-cove, glass-bodies" value={f.collections} onChange={set("collections")} /></Field>
          <Field label="Text"><textarea className="input mt-2 h-96 py-3 font-mono text-[13px] leading-relaxed" value={f.body} onChange={set("body")} /></Field>
          <p className="text-[12px] text-dim">Leave an empty line between paragraphs. ## heading, **bold**, *italic*, [text](https://…), &gt; quote, - list. A line with only /collection/… or /item/…/1 shows its card.</p>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-primary" disabled={!ready} onClick={() => save(f.publishedAt ?? new Date().toISOString(), "Published")}>{f.publishedAt ? "Save" : "Publish"}</button>
            <button className="btn btn-ghost" disabled={!ready} onClick={() => save(null, f.publishedAt ? "Taken back to the drafts" : "Draft saved")}>{f.publishedAt ? "Take it down" : "Save draft"}</button>
            <button className="btn btn-ghost" onClick={() => setF(null)}>Close</button>
          </div>
        </div>
        <div className="panel p-6">
          <div className="label mb-4">Preview</div>
          <h1 className="display text-3xl font-bold mb-5">{f.title || "Title"}</h1>
          <Markdown text={f.body} />
        </div>
      </div>
    );
  }
  return (
    <>
      <button className="btn btn-primary mb-5" onClick={() => setF({ ...BLANK, publishedAt: null, saved: false })}>Write an article</button>
      {!rows ? <div className="panel h-40 animate-pulse" /> : !rows.length ? <Empty title="No articles yet" /> : (
        <div className="panel divide-y divide-line">
          {rows.map((a) => (
            <div key={a.slug} className="px-5 py-3 flex flex-wrap items-center gap-4 text-sm">
              <button className="font-medium hover:text-brand text-left flex-1" onClick={() => edit(a.slug)}>{a.title}</button>
              <span className="text-muted">{KINDS[a.kind]}</span>
              <span className="text-muted">{articleDay(a.publishedAt)}</span>
              {a.publishedAt && <Link href={`/journal/${a.slug}`} className="text-brand">Read</Link>}
              <Remove name={a.title} act={() => api.articleRemove(a.slug)} />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ Sets */

/** "Queen: Piece=Queen, Style=Glass" or "Number one: #1, #7", one piece a line. */
export function parsePieces(text: string): SetPiece[] {
  return text.split("\n").filter((l) => l.trim()).map((l) => {
    const cut = l.indexOf(":");
    if (cut < 1) throw new Error(`"${l.trim()}" needs a name, a colon, and what fits.`);
    const p: SetPiece = { name: l.slice(0, cut).trim() };
    for (const part of l.slice(cut + 1).split(",").map((x) => x.trim()).filter(Boolean)) {
      const number = part.match(/^#(\d+)$/);
      const eq = part.indexOf("=");
      if (number) p.tokenIds = [...(p.tokenIds ?? []), Number(number[1])];
      else if (eq > 0) p.traits = { ...p.traits, [part.slice(0, eq).trim()]: part.slice(eq + 1).trim() };
      else throw new Error(`"${part}" is not #number or Trait=Value.`);
    }
    return p;
  });
}

export function SetsDesk() {
  const rows = useApi<{ sets: ItemSet[] }>("/v1/sets").data?.sets;
  const { collections } = useCatalog();
  const decide = useDecide();
  const games = collections.filter((c) => c.category === "games");
  const start = { name: "", blurb: "", collection: "", endsAt: "", pieces: "" };
  const [f, setF] = useState(start);
  const set = (k: keyof typeof start) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = () => decide(async () => {
    const { empty } = await api.setSave(slugOf(f.name), { name: f.name, blurb: f.blurb, collection: f.collection || games[0].slug, endsAt: f.endsAt || null, pieces: parsePieces(f.pieces) });
    if (empty.length) throw new Error(`Saved, but no item fits: ${empty.join(", ")}. Check the traits.`);
    setF(start);
  }, "Set saved");
  return (
    <div className="grid lg:grid-cols-2 gap-6 items-start">
      <div className="panel divide-y divide-line">
        {rows?.map((s) => (
          <div key={s.slug} className="px-5 py-3 flex items-center gap-4 text-sm">
            <span className="flex-1"><span className="font-medium">{s.name}</span><span className="block text-muted">{s.collection}, {s.pieces.length} pieces</span></span>
            <Remove name={s.name} act={() => api.setRemove(s.slug)} />
          </div>
        ))}
      </div>
      <div className="panel p-5 space-y-4">
        <h2 className="font-semibold text-lg">New set</h2>
        <p className="text-[13px] text-muted">Saving a name that exists replaces that set.</p>
        <Field label="Name"><input className="input mt-2" maxLength={80} value={f.name} onChange={set("name")} /></Field>
        <Field label="In a few words"><input className="input mt-2" maxLength={500} value={f.blurb} onChange={set("blurb")} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Collection"><select className="input mt-2" value={f.collection} onChange={set("collection")}>{games.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</select></Field>
          <Field label="Season ends (optional)"><input type="date" className="input mt-2" value={f.endsAt} onChange={set("endsAt")} /></Field>
        </div>
        <Field label="Pieces, one a line"><textarea className="input mt-2 h-40 py-3 font-mono text-[13px]" placeholder={"Queen: Piece=Queen, Style=Glass\nFirst board: #1, #7"} value={f.pieces} onChange={set("pieces")} /></Field>
        <button className="btn btn-primary" disabled={f.name.trim().length < 2 || !f.pieces.trim()} onClick={save}>Save set</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Quests */

const STEP = { buy: "Buy items", sell: "Sell items", mint: "Mint items", hold: "Hold items", set: "Complete a set", play: "Play matches", event: "Do something on a partner's site" };
type Row = { kind: QuestStep["kind"]; count: string; category: string; set: string; event: string; label: string };
const ROW: Row = { kind: "buy", count: "1", category: "", set: "", event: "", label: "" };

function toStep(r: Row): QuestStep {
  const count = Number(r.count);
  if (r.kind === "set") return { kind: "set", set: r.set };
  if (r.kind === "play") return { kind: "play", count };
  if (r.kind === "event") return { kind: "event", event: r.event.trim(), label: r.label.trim(), count };
  return { kind: r.kind, count, ...(r.category ? { category: r.category as "art" } : {}) };
}

export function QuestsDesk() {
  const rows = useApi<{ quests: (QuestInput & { slug: string })[] }>("/v1/admin/quests").data?.quests;
  const sets = useApi<{ sets: ItemSet[] }>("/v1/sets").data?.sets ?? [];
  const decide = useDecide();
  const start = { name: "", blurb: "", badge: "", endsAt: "" };
  const [f, setF] = useState(start);
  const [steps, setSteps] = useState<Row[]>([ROW]);
  const set = (k: keyof typeof start) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const change = (i: number, v: Partial<Row>) => setSteps(steps.map((s, n) => (n === i ? { ...s, ...v } : s)));
  const save = async () => {
    if (await decide(() => api.questSave(slugOf(f.name), { ...f, endsAt: f.endsAt || null, steps: steps.map((s) => toStep({ ...s, set: s.set || sets[0]?.slug || "" })) }), "Quest saved")) {
      setF(start);
      setSteps([ROW]);
    }
  };
  return (
    <div className="grid lg:grid-cols-2 gap-6 items-start">
      <div className="panel divide-y divide-line">
        {rows?.map((q) => (
          <div key={q.slug} className="px-5 py-3 flex items-center gap-4 text-sm">
            <span className="flex-1"><span className="font-medium">{q.name}</span><span className="block text-muted">Badge {q.badge}, {q.steps.length} {q.steps.length === 1 ? "step" : "steps"}</span></span>
            <Remove name={q.name} act={() => api.questRemove(q.slug)} />
          </div>
        ))}
      </div>
      <div className="panel p-5 space-y-4">
        <h2 className="font-semibold text-lg">New quest</h2>
        <p className="text-[13px] text-muted">Saving a name that exists replaces that quest. Removing a quest also removes its badges.</p>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Name"><input className="input mt-2" maxLength={80} value={f.name} onChange={set("name")} /></Field>
          <Field label="Badge"><input className="input mt-2" maxLength={40} value={f.badge} onChange={set("badge")} /></Field>
        </div>
        <Field label="In a few words"><input className="input mt-2" maxLength={500} value={f.blurb} onChange={set("blurb")} /></Field>
        <Field label="Ends (optional)"><input type="date" className="input mt-2" value={f.endsAt} onChange={set("endsAt")} /></Field>
        <div className="space-y-3">
          {steps.map((s, i) => (
            <div key={i} className="rounded-xl border border-line p-3 grid grid-cols-2 gap-2">
              <select className="input" aria-label={`Step ${i + 1}`} value={s.kind} onChange={(e) => change(i, { kind: e.target.value as Row["kind"] })}>{Object.entries(STEP).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              {s.kind === "set" ? (
                <select className="input" aria-label="Set" value={s.set} onChange={(e) => change(i, { set: e.target.value })}>{sets.map((x) => <option key={x.slug} value={x.slug}>{x.name}</option>)}</select>
              ) : <input type="number" min={1} className="input num" aria-label="How many" value={s.count} onChange={(e) => change(i, { count: e.target.value })} />}
              {["buy", "sell", "mint", "hold"].includes(s.kind) && <select className="input col-span-2" aria-label="Category" value={s.category} onChange={(e) => change(i, { category: e.target.value })}><option value="">Any category</option><option value="estate">Property</option><option value="games">Game items</option><option value="art">Art</option></select>}
              {s.kind === "event" && <>
                <input className="input" aria-label="Event" placeholder="terracity.visit-property" value={s.event} onChange={(e) => change(i, { event: e.target.value })} />
                <input className="input" aria-label="What to do" placeholder="Look at a property on TERRACITY" value={s.label} onChange={(e) => change(i, { label: e.target.value })} />
              </>}
              {steps.length > 1 && <button className="text-[13px] text-rose justify-self-start" onClick={() => setSteps(steps.filter((_, n) => n !== i))}>Remove step</button>}
            </div>
          ))}
          {steps.length < 8 && <button className="btn btn-ghost h-9 text-[13px]" onClick={() => setSteps([...steps, ROW])}>Add a step</button>}
        </div>
        <button className="btn btn-primary" disabled={f.name.trim().length < 2 || f.badge.trim().length < 2} onClick={save}>Save quest</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- Partner keys */

export function KeysDesk() {
  const rows = useApi<{ keys: AdminKey[] }>("/v1/admin/keys").data?.keys;
  if (!rows) return <div className="panel h-40 animate-pulse" />;
  return (
    <>
      <p className="text-sm text-muted mb-5 max-w-3xl">Anyone can make a key for reading. Only give a key the right to report when you know who holds it: matches count in item figures, and events count in quests.</p>
      {!rows.length ? <Empty title="Nobody has made a key yet" /> : <div className="panel divide-y divide-line">{rows.map((k) => <KeyRow key={`${k.id}-${k.scopes}`} k={k} />)}</div>}
    </>
  );
}

function KeyRow({ k }: { k: AdminKey }) {
  const decide = useDecide();
  const [plays, setPlays] = useState(k.scopes.includes("matches"));
  const [name, setName] = useState(k.scopes.find((s) => s.startsWith("quests:"))?.slice(7) ?? "");
  const [quota, setQuota] = useState(String(k.dailyQuota));
  const scopes = [...(plays ? ["matches"] : []), ...(name.trim() ? [`quests:${name.trim()}`] : [])];
  return (
    <div className="px-5 py-4 flex flex-wrap items-center gap-x-5 gap-y-3 text-sm">
      <span className="flex-1 min-w-48"><span className="font-medium">{k.name}</span> <code className="num text-dim">{k.prefix}…</code><span className="block mt-1"><OwnerChip addr={k.address} /></span></span>
      <label className="inline-flex items-center gap-2"><input type="checkbox" className="accent-[var(--brand)]" checked={plays} onChange={(e) => setPlays(e.target.checked)} /> May report matches</label>
      <label className="inline-flex items-center gap-2">Events named <input className="input h-9 w-36" placeholder="terracity" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="inline-flex items-center gap-2">A day <input type="number" min={1} className="input num h-9 w-28" value={quota} onChange={(e) => setQuota(e.target.value)} /></label>
      <button className="btn btn-soft h-9" onClick={() => decide(() => api.keyRights(k.id, { scopes, dailyQuota: Number(quota) }), "Rights changed")}>Save</button>
    </div>
  );
}
