"use client";

import { useState } from "react";
import { Download, FileText, Lock, Trash2, Upload } from "lucide-react";
import { OwnerChip } from "@/components/Cards";
import { Columns, TimeLines } from "@/components/charts";
import { Stat, Tez } from "@/components/ui";
import { api, type DataFile, type Me, type PropertyFigures, type PropertyUpdate } from "@/lib/api";
import { fmtUsd, type Collection } from "@/lib/data";
import { useStore } from "@/lib/store";
import { invalidate, useApi } from "@/lib/use-api";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const KINDS: Record<string, string> = { agreement: "Operating agreement", appraisal: "Appraisal", title: "Title", lease: "Lease", insurance: "Insurance", report: "Report", other: "Other" };
const ACCESS: Record<DataFile["access"], string> = { public: "Everyone", verified: "Verified investors", holders: "Unit holders" };

/** Valuation, rent, occupancy and the data room of one property. */
export default function PropertyView({ c }: { c: Collection }) {
  const store = useStore();
  const signedIn = !!store.wallet?.signedIn;
  const p = useApi<PropertyFigures>(`/v1/collections/${c.slug}/property`, { every: 60_000 }).data;
  const me = useApi<Me>(signedIn ? "/v1/me" : null).data;
  const issuer = signedIn && (store.wallet!.address === c.creatorAddr || !!me?.admin);
  if (!p) return <div className="mt-6 panel h-64 animate-pulse" />;

  const lines = [
    { name: "Appraised value", color: "var(--brand)", step: true, points: p.appraisals.map((a) => ({ day: a.day, v: a.usd })) },
    { name: "Implied by unit sales", color: "var(--gold)", points: p.implied.map((a) => ({ day: a.day, v: a.usd })) },
  ].filter((l) => l.points.length);
  const occupied = p.occupancy.at(-1);
  const paid = [...p.rent].reverse().filter((r) => r.totalUsd != null).slice(-8);
  const demo = !c.onChain;
  return (
    <div className="mt-6 space-y-4">
      {demo && <p className="text-[13px] text-muted">This is a demo property. Its figures are made up.</p>}
      <div className="panel p-5 grid grid-cols-2 sm:grid-cols-4 gap-5">
        <Stat label="Appraised value">{p.valuation ? fmtUsd(p.valuation.usd) : "—"}{p.valuation && <Note>{day(p.valuation.day)}, {p.valuation.source}</Note>}</Stat>
        <Stat label="Rent paid, 12 months">{p.yieldPct == null ? "—" : `${p.yieldPct}%`}<Note>{p.yieldPct == null ? "Nothing paid yet" : `of the issue price, in ${p.paidTimes} ${p.paidTimes === 1 ? "payout" : "payouts"}`}</Note></Stat>
        <Stat label="Occupancy">{occupied ? `${occupied.pct}%` : "—"}{occupied && <Note>{day(occupied.day)}</Note>}</Stat>
        <Stat label="Next payout">{p.nextPayout ? day(p.nextPayout) : "—"}<Note>{p.nextPayout ? "Planned by the issuer" : "No date given"}</Note></Stat>
      </div>

      {lines.length > 0 && (
        <section className="panel p-5">
          <h2 className="font-semibold text-lg">Value of the whole property</h2>
          <p className="text-[13px] text-muted mt-1 mb-5">What appraisers say, against the price paid for single units times all {c.estate!.totalUnits.toLocaleString("en-US")} units.</p>
          <TimeLines lines={lines} fmt={(v) => fmtUsd(v)} label="Appraised value and value implied by unit sales, in US dollars" />
        </section>
      )}

      <section className="panel p-5">
        <h2 className="font-semibold text-lg">Rent paid to holders</h2>
        {!p.rent.length ? <p className="text-sm text-muted mt-2">No rent was paid out yet.</p> : (
          <>
            {paid.length > 1 && <div className="mt-6"><Columns data={paid.map((r) => r.totalUsd!)} names={paid.map((r) => r.period)} tip={(i) => `${paid[i].period}: ${fmtUsd(paid[i].totalUsd!, false)}`} label="Rent paid per period, in US dollars" /></div>}
            <div className="mt-6 overflow-x-auto">
              <table className="w-full text-sm min-w-[620px]">
                <thead><tr className="text-left text-[12px] text-muted">{["Period", "Paid on", "Total", "In dollars", "Per unit", "Holders", "Collected"].map((h) => <th key={h} className="font-medium py-2 pr-4">{h}</th>)}</tr></thead>
                <tbody>
                  {p.rent.map((r) => (
                    <tr key={`${r.id}-${r.period}`} className="border-t border-line num">
                      <td className="py-2.5 pr-4">{r.period}</td>
                      <td className="pr-4">{day(r.at)}</td>
                      <td className="pr-4"><Tez v={r.totalTez} compact={false} /></td>
                      <td className="pr-4">{r.totalUsd == null ? "—" : fmtUsd(r.totalUsd, false)}</td>
                      <td className="pr-4">{r.perUnitUsd == null ? "—" : `$${r.perUnitUsd}`}</td>
                      <td className="pr-4">{r.demo ? "—" : r.holders}</td>
                      <td>{r.demo ? "—" : `${r.collectedPct}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <section className="panel p-5">
          <h2 className="font-semibold text-lg">Neighbourhood</h2>
          {!p.area ? <p className="text-sm text-muted mt-2">The issuer gave no figures for the area.</p> : (
            <>
              <div className="mt-4 grid grid-cols-2 gap-5">
                <Stat label="Typical rent">{p.area.rentUsd == null ? "—" : `${fmtUsd(p.area.rentUsd, false)} per m² a month`}</Stat>
                <Stat label="Homes empty">{p.area.vacancyPct == null ? "—" : `${p.area.vacancyPct}%`}</Stat>
              </div>
              <p className="text-[12px] text-dim mt-4">Reported by the issuer on {day(p.area.day)}. Source: {p.area.source}.</p>
            </>
          )}
        </section>
        <DataRoom c={c} issuer={issuer} />
      </div>
      {issuer && <Report c={c} />}
    </div>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => <div className="text-[12px] text-dim font-normal mt-0.5">{children}</div>;

function useDo() {
  const { toast } = useStore();
  return async (job: () => Promise<unknown>, done?: string) => {
    try {
      await job();
      if (done) toast({ title: done, tone: "ok" });
      return true;
    } catch (err) {
      toast({ title: "Not done", body: err instanceof Error ? err.message : undefined, tone: "warn" });
      return false;
    }
  };
}

function DataRoom({ c, issuer }: { c: Collection; issuer: boolean }) {
  const store = useStore();
  const run = useDo();
  const path = `/v1/collections/${c.slug}/documents`;
  // Who is asking changes what may be opened.
  const { data, refresh } = useApi<{ documents: DataFile[] }>(path);
  const who = store.wallet?.signedIn ? store.wallet.address : null;
  const [seen, setSeen] = useState(who);
  if (seen !== who) {
    setSeen(who);
    refresh();
  }
  const [readers, setReaders] = useState<number | null>(null);
  const docs = data?.documents ?? [];
  const open = (d: DataFile) => {
    if (d.open) return void run(async () => window.location.assign(await api.documentLink(d.id)));
    if (!who) return store.requireSignIn(() => refresh());
    if (d.access === "verified") return store.setKycOpen(true);
    store.toast({ title: "For holders of this property", body: "You can open it once you hold a unit.", tone: "warn" });
  };
  return (
    <section className="panel p-5">
      <h2 className="font-semibold text-lg">Documents</h2>
      {!docs.length && <p className="text-sm text-muted mt-2">The issuer added no documents yet.</p>}
      <div className="mt-2 divide-y divide-line">
        {docs.map((d) => (
          <div key={d.id} className="py-3">
            <div className="flex items-center gap-3 text-sm">
              <FileText className="w-4 h-4 text-muted shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="font-medium truncate">{d.title}</div>
                <div className="text-[12px] text-dim">{KINDS[d.kind] ?? d.kind} · {ACCESS[d.access]} · {day(d.at)} · {Math.max(1, Math.round(d.bytes / 1024)).toLocaleString("en-US")} KB</div>
              </div>
              {issuer && <button className="text-[13px] text-muted hover:text-fg" onClick={() => setReaders(readers === d.id ? null : d.id)}>Readers</button>}
              {issuer && <button className="text-muted hover:text-rose" aria-label={`Remove ${d.title}`} onClick={async () => (await run(() => api.documentRemove(c.slug, d.id), "Document removed")) && refresh()}><Trash2 className="w-4 h-4" /></button>}
              <button className="btn btn-soft h-9 px-3 text-[13px]" aria-label={`Open ${d.title}`} onClick={() => open(d)}>{d.open ? <Download className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />} Open</button>
            </div>
            <div className="mt-1 pl-7 text-[11px] text-dim num truncate" title={d.sha256}>SHA-256 {d.sha256}</div>
            {readers === d.id && <Readers path={`${path}/${d.id}/reads`} />}
          </div>
        ))}
      </div>
      {issuer && <UploadForm slug={c.slug} done={refresh} />}
    </section>
  );
}

function Readers({ path }: { path: string }) {
  const rows = useApi<{ reads: { address: string | null; at: string }[] }>(path, { ttl: 0 }).data?.reads;
  if (!rows) return null;
  return (
    <ul className="mt-2 pl-7 space-y-1 text-[13px]">
      {!rows.length && <li className="text-muted">Nobody opened it yet.</li>}
      {rows.map((r, i) => <li key={i} className="flex justify-between gap-4">{r.address ? <OwnerChip addr={r.address} /> : <span className="text-muted">Not signed in</span>}<span className="text-dim">{day(r.at)}</span></li>)}
    </ul>
  );
}

function UploadForm({ slug, done }: { slug: string; done: () => void }) {
  const run = useDo();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("report");
  const [access, setAccess] = useState<DataFile["access"]>("verified");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    if (await run(() => api.documentAdd(slug, { title: title.trim(), kind, access }, file!), "Document added")) {
      setFile(null);
      setTitle("");
      done();
    }
    setBusy(false);
  };
  return (
    <div className="mt-4 pt-4 border-t border-line space-y-3">
      <label className="block"><span className="label">File (PDF, PNG or JPEG)</span><input key={file ? "has" : "none"} type="file" accept="application/pdf,image/png,image/jpeg" className="mt-2 block w-full text-sm" onChange={(e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        setFile(f);
        if (!title) setTitle(f.name.replace(/\.[^.]+$/, "").slice(0, 120));
      }} />{file && <span className="text-[13px] text-muted">{file.name}</span>}</label>
      <label className="block"><span className="label">Title</span><input className="input mt-2" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block"><span className="label">Type</span><select className="input mt-2" value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="block"><span className="label">Who may open it</span><select className="input mt-2" value={access} onChange={(e) => setAccess(e.target.value as DataFile["access"])}>{Object.entries(ACCESS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      <button className="btn btn-primary" disabled={!file || title.trim().length < 2 || busy} onClick={send}><Upload className="w-4 h-4" /> {busy ? "Sending…" : "Add document"}</button>
    </div>
  );
}

const FIELDS = [
  ["valuationUsd", "Appraised value ($)"],
  ["occupancyPct", "Occupancy (%)"],
  ["areaRentUsd", "Area: rent ($ per m² a month)"],
  ["areaVacancyPct", "Area: homes empty (%)"],
] as const;

/** The issuer's figures. Each entry keeps its date and its source. */
function Report({ c }: { c: Collection }) {
  const run = useDo();
  const path = `/v1/collections/${c.slug}/updates`;
  const { data, refresh } = useApi<{ updates: PropertyUpdate[] }>(path);
  const today = new Date().toISOString().slice(0, 10);
  const empty = { day: today, source: "", nextPayout: "", valuationUsd: "", occupancyPct: "", areaRentUsd: "", areaVacancyPct: "" };
  const [f, setF] = useState(empty);
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const changed = () => {
    refresh();
    invalidate(`/v1/collections/${c.slug}/property`);
  };
  const save = async () => {
    const figures = Object.fromEntries(FIELDS.flatMap(([k]) => (f[k].trim() ? [[k, Number(f[k])]] : [])));
    const ok = await run(() => api.updateAdd(c.slug, { day: f.day, source: f.source.trim(), ...figures, ...(f.nextPayout ? { nextPayout: f.nextPayout } : {}) }), "Figures saved");
    if (!ok) return;
    setF(empty);
    changed();
  };
  return (
    <section className="panel p-5">
      <h2 className="font-semibold text-lg">Report figures</h2>
      <p className="text-[13px] text-muted mt-1">For the issuer. Everyone sees the figures with their date and source. Leave out what did not change.</p>
      <div className="mt-4 grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <label className="block"><span className="label">Date of the figures</span><input type="date" className="input mt-2" value={f.day} onChange={set("day")} /></label>
        <label className="block"><span className="label">Next payout</span><input type="date" className="input mt-2" min={today} value={f.nextPayout} onChange={set("nextPayout")} /></label>
        {FIELDS.map(([k, name]) => <label key={k} className="block"><span className="label">{name}</span><input type="number" min={0} step="any" className="input num mt-2" value={f[k]} onChange={set(k)} /></label>)}
        <label className="block sm:col-span-2"><span className="label">Source</span><input className="input mt-2" maxLength={120} placeholder="Who appraised or counted this" value={f.source} onChange={set("source")} /></label>
      </div>
      <button className="btn btn-primary mt-4" disabled={f.source.trim().length < 2 || !(f.nextPayout || FIELDS.some(([k]) => f[k].trim()))} onClick={save}>Save figures</button>
      <div className="mt-5 divide-y divide-line text-sm">
        {data?.updates.map((u) => (
          <div key={u.id} className="py-2.5 flex items-center gap-4">
            <span className="text-muted num w-28 shrink-0">{day(u.day)}</span>
            <span className="flex-1 min-w-0">{[
              u.valuationUsd != null && `Value ${fmtUsd(u.valuationUsd)}`,
              u.occupancyPct != null && `${u.occupancyPct}% occupied`,
              u.nextPayout && `next payout ${day(u.nextPayout)}`,
              u.areaRentUsd != null && `area rent ${fmtUsd(u.areaRentUsd, false)} per m²`,
              u.areaVacancyPct != null && `area ${u.areaVacancyPct}% empty`,
            ].filter(Boolean).join(", ")} <span className="text-dim">({u.source})</span></span>
            <button className="text-muted hover:text-rose" aria-label={`Remove the figures of ${day(u.day)}`} onClick={async () => (await run(() => api.updateRemove(c.slug, u.id), "Figures removed")) && changed()}><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
      </div>
    </section>
  );
}
