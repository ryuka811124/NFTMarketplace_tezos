"use client";

import { useState } from "react";
import { Copy, Trash2 } from "lucide-react";
import { api, type ApiKey, type Webhook } from "@/lib/api";
import { useCatalog } from "@/lib/catalog";
import { API_URL } from "@/lib/chain";
import { useStore } from "@/lib/store";
import { useApi } from "@/lib/use-api";

const READS: [string, string][] = [
  ["/v1/collections", "Every collection, with floor, volume and owners. Filter with category and verified."],
  ["/v1/collections/:slug", "One collection."],
  ["/v1/collections/:slug/items", "Its items. status, sort, q, min, max, limit, offset, and trait=Type:Value, which may be repeated."],
  ["/v1/collections/:slug/history", "Daily floor, volume, sales and owners."],
  ["/v1/collections/:slug/traits", "Its traits, with counts, listings and floors."],
  ["/v1/collections/:slug/holders", "How its units are spread over holders."],
  ["/v1/collections/:slug/sales", "Single sales of the last days, for charts."],
  ["/v1/collections/:slug/property", "For a property: appraisals, the value implied by sales, occupancy and rent paid."],
  ["/v1/accounts/:address/rent", "Rent that an address can collect or has collected."],
  ["/v1/accounts/:address/investor", "Whether an address may hold property units, and until when."],
  ["/v1/items/:slug/:id", "One item: holders, listings, offers, sales and activity."],
  ["/v1/items/:slug/:id/usage", "For a game item: matches, win rate and whether it is equipped."],
  ["/v1/items/:slug/:id/provenance", "Every owner of an item since its mint."],
  ["/v1/sets?address=", "Sets of game items, with held pieces and the cheapest offer for each gap."],
  ["/v1/quests?address=", "Quests and how far an address is."],
  ["/v1/accounts/:address/artist", "Works, collectors and creator earnings of an artist."],
  ["/v1/articles", "The journal. Add /:slug for the text."],
  ["/v1/drops.ics", "Coming drops as a calendar."],
  ["/v1/activity", "Sales, listings, offers, transfers and mints. Filter with collection and kind; page with before."],
  ["/v1/accounts/:address/items", "What an address holds. by=creator for what it made."],
  ["/v1/accounts/:address/activity", "What an address did."],
  ["/v1/accounts/:address/reputation", "Badges, wallet age, completed trades and upheld reports."],
  ["/v1/accounts/:address/portfolio", "Value, cost and gains. Add /history for daily values."],
  ["/v1/accounts/:address/tax.csv?year=", "A year of purchases, sales, transfers and rent as a spreadsheet."],
  ["/v1/drops", "Live and coming drops."],
  ["/v1/search?q=", "Collections, items and creators. Forgives typing errors."],
  ["/v1/media/:cid?w=640", "An IPFS picture, resized."],
];
const REPORTS: [string, string, string][] = [
  ["POST /v1/partners/matches", "A finished match. Items that a player does not hold are named in the answer and not counted.", `{ "id": "match-81", "game": "Backgammon", "endedAt": "2026-12-20T18:00:00Z",
  "players": [{ "address": "tz1…", "result": "win", "items": [{ "slug": "arena-boards", "tokenId": 12 }] }] }`],
  ["PUT /v1/partners/equipped", "Everything a player has switched on in your game now. It replaces the last report.", `{ "address": "tz1…", "items": [{ "slug": "arena-boards", "tokenId": 12 }] }`],
  ["POST /v1/partners/events", "Something a player did that a quest asks for. Its name starts with the name our team gave your key.", `{ "id": "visit-5512", "address": "tz1…", "event": "terracity.visit-property" }`],
];
const EVENTS = ["sale", "list", "offer", "transfer", "mint"];

const VERIFY = `import { createHmac, timingSafeEqual } from "node:crypto";

// header: the x-terrastra-signature header, body: the raw request body
function isFromTerrastra(header, body, secret) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((x) => x.split("=")));
  if (Math.abs(Date.now() / 1000 - t) > 300) return false;
  const want = createHmac("sha256", secret).update(\`\${t}.\${body}\`).digest("hex");
  return v1.length === want.length && timingSafeEqual(Buffer.from(v1), Buffer.from(want));
}`;

export default function DevelopersView() {
  const store = useStore();
  return (
    <div className="mx-auto max-w-4xl px-4 sm:px-6 pt-10">
      <div className="label mb-2">Developers</div>
      <h1 className="display text-4xl sm:text-5xl font-bold">Build on Terrastra</h1>
      <p className="text-muted mt-3 max-w-2xl">The API this site runs on is open to games, portfolio trackers and bots. Reading needs no key. A key gives you a higher limit of your own.</p>

      <Section title="Reading">
        <p className="text-sm text-muted">Base address <Code>{API_URL}</Code>. Answers are JSON, and prices are in tez. Without a key you can make 300 requests a minute; with one, 1,200, up to your key&apos;s daily quota. Send it as <Code>x-api-key</Code>, from a server and never from a web page.</p>
        <div className="mt-4 divide-y divide-line">
          {READS.map(([path, what]) => (
            <div key={path} className="py-2.5 grid sm:grid-cols-[280px_1fr] gap-x-4 gap-y-0.5 text-sm">
              <code className="num text-[13px] break-all">{path}</code>
              <span className="text-muted">{what}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Reporting from a game or a partner site">
        <p className="text-sm text-muted">Our team has to allow this for your key first. Give every report an <Code>id</Code> of your own: sending it twice counts once.</p>
        <div className="mt-4 divide-y divide-line">
          {REPORTS.map(([path, what, body]) => (
            <div key={path} className="py-3 text-sm">
              <code className="num text-[13px]">{path}</code>
              <p className="text-muted mt-1">{what}</p>
              <pre className="mt-2 rounded-xl bg-card-2 p-3 text-[12.5px] overflow-x-auto num">{body}</pre>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Live stream">
        <p className="text-sm text-muted">Open a WebSocket to <Code>{`${API_URL.replace(/^http/, "ws")}/v1/stream`}</Code>. Filter with <Code>collection</Code>, <Code>address</Code> and <Code>kind</Code>. Each message has a <Code>type</Code>: <Code>activity</Code> carries an entry like those of <Code>/v1/activity</Code>, and <Code>block</Code> the latest level.</p>
      </Section>

      {store.wallet?.signedIn ? (
        <>
          <Keys />
          <Webhooks />
        </>
      ) : (
        <Section title="Keys and webhooks">
          <p className="text-sm text-muted">They belong to your wallet.</p>
          <button className="btn btn-primary mt-4" onClick={() => store.requireSignIn(() => {})}>Sign in</button>
        </Section>
      )}

      <Section title="Checking a webhook">
        <p className="text-sm text-muted">We send a JSON body with <Code>id</Code>, <Code>type</Code>, <Code>createdAt</Code> and <Code>data</Code>, and expect a 2xx answer within 10 seconds. Failed calls are tried again for about an hour, so the same <Code>id</Code> can arrive twice. After 20 failures in a row the webhook is switched off.</p>
        <pre className="mt-4 rounded-xl bg-card-2 p-4 text-[12.5px] leading-relaxed overflow-x-auto num">{VERIFY}</pre>
      </Section>
    </div>
  );
}

function useDo(refresh: () => void) {
  const { toast } = useStore();
  return (job: () => Promise<unknown>, done?: string) =>
    job()
      .then(() => {
        if (done) toast({ title: done, tone: "ok" });
        refresh();
      })
      .catch((err: Error) => toast({ title: "That did not work", body: err.message, tone: "warn" }));
}

function Keys() {
  const { data, refresh } = useApi<{ keys: ApiKey[] }>("/v1/me/api-keys");
  const [name, setName] = useState("");
  const [made, setMade] = useState("");
  const act = useDo(refresh);
  return (
    <Section title="API keys">
      {made && <Once label="Copy your new key now. It is not shown again." value={made} />}
      <ul className="divide-y divide-line">
        {data?.keys.map((k) => (
          <li key={k.id} className="py-3 flex items-center gap-3 text-sm">
            <span className="flex-1"><span className="font-medium">{k.name}</span> <code className="num text-dim">{k.prefix}…</code>{k.scopes.length > 0 && <span className="text-[12px] text-mint"> may report {k.scopes.join(", ")}</span>}</span>
            <span className="num text-[12px] text-muted">{k.usedToday.toLocaleString()} of {k.dailyQuota.toLocaleString()} today</span>
            <button aria-label={`Revoke ${k.name}`} className="text-dim hover:text-rose" onClick={() => act(() => api.keyRemove(k.id), "Key revoked")}><Trash2 className="w-4 h-4" /></button>
          </li>
        ))}
      </ul>
      <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => setMade((await api.keyAdd(name)).key)).then(() => setName("")); }}>
        <input className="input h-10" required maxLength={60} placeholder="What is it for?" aria-label="Key name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn-primary h-10 shrink-0">Create key</button>
      </form>
    </Section>
  );
}

function Webhooks() {
  const { data, refresh } = useApi<{ webhooks: Webhook[] }>("/v1/me/webhooks");
  const { collections } = useCatalog();
  const [url, setUrl] = useState("");
  const [slug, setSlug] = useState("");
  const [events, setEvents] = useState<string[]>(["sale"]);
  const [made, setMade] = useState("");
  const act = useDo(refresh);
  return (
    <Section title="Webhooks">
      {made && <Once label="Copy the signing secret now. It is not shown again." value={made} />}
      <ul className="divide-y divide-line">
        {data?.webhooks.map((w) => (
          <li key={w.id} className="py-3 flex flex-wrap items-center gap-3 text-sm">
            <span className="flex-1 min-w-52">
              <span className="block font-medium break-all">{w.url}</span>
              <span className="block text-[12px] text-muted">
                {w.events.join(", ")} · {w.slug ?? "all collections"} · {!w.active ? "switched off after repeated failures" : w.lastStatus ? `last answer ${w.lastStatus}` : "nothing sent yet"}
              </span>
            </span>
            <button className="btn btn-soft h-8 text-[12px]" onClick={() => act(() => api.webhookTest(w.id), "Test event queued").then(() => setTimeout(refresh, 4_000))}>{w.active ? "Send test" : "Test and switch on"}</button>
            <button aria-label="Delete webhook" className="text-dim hover:text-rose" onClick={() => act(() => api.webhookRemove(w.id), "Webhook deleted")}><Trash2 className="w-4 h-4" /></button>
          </li>
        ))}
      </ul>
      <form
        className="mt-4 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            setMade((await api.webhookAdd({ url, events, slug: slug || undefined })).secret);
            setUrl("");
          });
        }}
      >
        <input className="input h-10" type="url" required placeholder="https://your-server.example/terrastra" aria-label="Webhook address" value={url} onChange={(e) => setUrl(e.target.value)} />
        <div className="flex flex-wrap items-center gap-2">
          {EVENTS.map((ev) => (
            <button type="button" key={ev} className="chip" data-on={events.includes(ev)} aria-pressed={events.includes(ev)} onClick={() => setEvents(events.includes(ev) ? events.filter((x) => x !== ev) : [...events, ev])}>{ev}</button>
          ))}
          <select className="input h-9 w-auto" aria-label="Collection" value={slug} onChange={(e) => setSlug(e.target.value)}>
            <option value="">All collections</option>
            {collections.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
          </select>
        </div>
        <button className="btn btn-primary h-10" disabled={!events.length}>Add webhook</button>
      </form>
    </Section>
  );
}

function Once({ label, value }: { label: string; value: string }) {
  const { toast } = useStore();
  return (
    <div className="rounded-xl border border-line-2 p-4 mb-4">
      <div className="text-sm">{label}</div>
      <button className="mt-2 inline-flex items-center gap-2 num text-[13px] text-left break-all text-brand" onClick={() => navigator.clipboard?.writeText(value).then(() => toast({ title: "Copied", tone: "info" }), () => {})}>
        {value} <Copy className="w-3.5 h-3.5 shrink-0" />
      </button>
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="panel p-6 mt-6">
    <h2 className="font-semibold text-lg mb-2">{title}</h2>
    {children}
  </section>
);
const Code = ({ children }: { children: React.ReactNode }) => <code className="num text-[13px] rounded bg-card-2 px-1.5 py-0.5 break-all">{children}</code>;
