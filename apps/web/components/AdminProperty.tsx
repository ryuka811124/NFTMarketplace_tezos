"use client";

// The admin tabs for investors, rent and new collections. What touches the
// chain is signed by the admin's own wallet, which must hold the operator role.

import { useState } from "react";
import { useDecide } from "@/components/AdminView";
import { OwnerChip } from "@/components/Cards";
import { Empty, Tez } from "@/components/ui";
import { api, get, type InvestorCheck, type Payout } from "@/lib/api";
import { allocateRent, cancelRent, finalizeRent, openRent, setInvestors } from "@/lib/calls";
import { useCatalog } from "@/lib/catalog";
import { shortAddr } from "@/lib/data";
import { invalidate, useApi } from "@/lib/use-api";
import { useTx } from "@/lib/use-tx";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const Field = ({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) => <label className={`block ${className}`}><span className="label">{label}</span>{children}</label>;

/* ------------------------------------------------------------- Investors */

interface Investors { provider: string; automatic: boolean; checks: InvestorCheck[] }

export function Investors() {
  const { data } = useApi<Investors>("/v1/admin/investors", { every: 30_000 });
  const { registry } = useCatalog().config.contracts;
  if (!registry) return <Empty title="No registry is set up" body="Deploy the registry contract and set REGISTRY_CONTRACT. Until then the check on the site is a demonstration." />;
  if (!data) return <div className="panel h-40 animate-pulse" />;
  return (
    <>
      <p className="text-sm text-muted mb-5 max-w-3xl">
        {data.provider === "persona" ? "Persona checks people and decides. You can overrule it here." : "No identity service is set up: check each person yourself, then decide."}{" "}
        {data.automatic ? "Decisions are written to the registry by this server." : "This server has no operator key: after approving, write each decision to the registry with your wallet."}
      </p>
      {!data.checks.length ? <Empty title="Nobody asked to be verified" /> : <div className="space-y-4">{data.checks.map((c) => <InvestorCard key={c.id} c={c} registry={registry} automatic={data.automatic} />)}</div>}
    </>
  );
}

function InvestorCard({ c, registry, automatic }: { c: InvestorCheck; registry: string; automatic: boolean }) {
  const decide = useDecide();
  const tx = useTx();
  const [note, setNote] = useState("");
  const [tier, setTier] = useState(1);
  const say = (approved: boolean) => decide(() => api.adminInvestor(c.id, { approved, tier, note: note.trim() }), approved ? "Investor approved" : "Investor turned down");
  const wanted = c.status === "approved" && !!c.expiresAt && Date.parse(c.expiresAt) > Date.now();
  const behind = c.status !== "pending" && wanted !== c.investor.verified;
  return (
    <div className="panel p-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <OwnerChip addr={c.address} />
        <span className="text-muted">Asked {day(c.createdAt)}, {c.provider === "persona" ? "through Persona" : "checked by hand"}</span>
        <span className="font-medium">{c.status === "pending" ? "Waiting" : c.status === "approved" ? `Approved, level ${c.tier}${c.expiresAt ? `, until ${day(c.expiresAt)}` : ""}` : "Turned down"}</span>
        <span className={c.investor.verified ? "text-mint" : "text-muted"}>{c.investor.verified ? "On the registry" : "Not on the registry"}</span>
      </div>
      <div className="mt-4 flex flex-col sm:flex-row gap-2">
        <input className="input flex-1" maxLength={500} placeholder="What did you check? (for the log, not for papers or numbers)" aria-label="What you checked" value={note} onChange={(e) => setNote(e.target.value)} />
        <select className="input sm:w-32" aria-label="Level" value={tier} onChange={(e) => setTier(+e.target.value)}>{[1, 2, 3].map((t) => <option key={t} value={t}>Level {t}</option>)}</select>
        <button className="btn btn-ghost" disabled={note.trim().length < 3} onClick={() => say(false)}>Turn down</button>
        <button className="btn btn-primary" disabled={note.trim().length < 3} onClick={() => say(true)}>Approve</button>
      </div>
      {behind && (automatic ? <p className="mt-3 text-[13px] text-muted">Being written to the registry.</p> : (
        <button className="btn btn-soft mt-3" disabled={tx.busy} onClick={async () => {
          if (await tx.run(wanted ? "Added to the registry" : "Taken off the registry", setInvestors(registry, [{ address: c.address, tier: wanted ? c.tier : 0, expiry: wanted ? c.expiresAt : null }]))) invalidate("/v1/admin/investors");
        }}>{tx.label ?? (wanted ? "Add to the registry" : "Take off the registry")}</button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ Rent */

const PER_OPERATION = 100;

interface Plan { contract: string; shares: { holder: string; units: number; mutez: number }[]; units: number; maxSupply: number | null }
const planOf = (slug: string, tokenId: number, level: number, totalMutez: number) => get<Plan>(`/v1/admin/rent/plan?${new URLSearchParams({ slug, tokenId: String(tokenId), level: String(level), totalMutez: String(totalMutez) })}`);

export function RentDesk() {
  const { rent } = useCatalog().config.contracts;
  const { data } = useApi<{ level: number | null; distributions: Payout[] }>("/v1/admin/rent", { every: 30_000 });
  if (!rent) return <Empty title="No rent contract is set up" body="Deploy the rent contract and set RENT_CONTRACT." />;
  if (!data) return <div className="panel h-40 animate-pulse" />;
  return (
    <div className="space-y-4">
      <OpenPayout rent={rent} level={data.level} />
      {data.distributions.map((d) => <PayoutCard key={`${d.rentContract}:${d.id}`} d={d} />)}
    </div>
  );
}

function OpenPayout({ rent, level }: { rent: string; level: number | null }) {
  const { collections } = useCatalog();
  const decide = useDecide();
  const tx = useTx();
  const homes = collections.filter((c) => c.estate && c.onChain);
  const [f, setF] = useState({ slug: "", token: "0", period: "", total: "", block: "" });
  const [plan, setPlan] = useState<{ key: string; p: Plan } | null>(null);
  const slug = f.slug || homes[0]?.slug || "";
  const block = Number(f.block || level);
  const mutez = Math.round(Number(f.total) * 1e6);
  const key = [slug, f.token, block, mutez].join();
  const ready = !!slug && block > 0 && mutez > 0 && f.token !== "" && !!f.period.trim();
  const p = plan?.key === key ? plan.p : null;
  if (!homes.length) return <Empty title="No property is on the chain yet" body="Add its collection first. Rent can be paid once the indexer has read its holders." />;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <section className="panel p-5">
      <h2 className="font-semibold text-lg">Pay rent</h2>
      <p className="text-[13px] text-muted mt-1">Three operations: pay the total in, set each holder&apos;s share, then close it so that holders can collect. Until it is closed, the payment can be taken back from the contract.</p>
      <div className="mt-4 grid sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <Field label="Property"><select className="input mt-2" value={slug} onChange={set("slug")}>{homes.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</select></Field>
        <Field label="Token number"><input type="number" min={0} className="input num mt-2" value={f.token} onChange={set("token")} /></Field>
        <Field label="Period"><input className="input mt-2" maxLength={40} placeholder="Q4 2026" value={f.period} onChange={set("period")} /></Field>
        <Field label="Total in tez"><input type="number" min={0} step="any" className="input num mt-2" value={f.total} onChange={set("total")} /></Field>
        <Field label="Holders at block"><input type="number" min={1} className="input num mt-2" placeholder={level ? String(level) : ""} value={f.block} onChange={set("block")} /></Field>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button className="btn btn-ghost" disabled={!ready} onClick={() => decide(async () => setPlan({ key, p: await planOf(slug, +f.token, block, mutez) }), "Shares worked out")}>Work out the shares</button>
        <button className="btn btn-primary" disabled={!p?.shares.length || tx.busy} onClick={async () => {
          const deadline = new Date(Date.now() + 400 * 86_400_000);
          if (!(await tx.run("Rent paid in", openRent(rent, { fa2: p!.contract, tokenId: +f.token, period: f.period.trim(), level: block, deadline, mutez })))) return;
          setPlan(null);
          invalidate("/v1/admin/rent");
        }}>{tx.label ?? "Pay it in"}</button>
        {p && <span className="text-sm text-muted">{!p.shares.length ? "Nobody held this token at that block." : `${p.shares.length} ${p.shares.length === 1 ? "holder" : "holders"} with ${p.units.toLocaleString("en-US")}${p.maxSupply ? ` of ${p.maxSupply.toLocaleString("en-US")}` : ""} units`}</span>}
      </div>
      {p && p.shares.length > 0 && (
        <div className="mt-4 max-h-56 overflow-y-auto divide-y divide-line text-sm">
          {p.shares.slice(0, 200).map((s) => <div key={s.holder} className="py-2 flex justify-between gap-4"><OwnerChip addr={s.holder} /><span className="num text-muted">{s.units.toLocaleString("en-US")} {s.units === 1 ? "unit" : "units"}</span><Tez v={s.mutez / 1e6} compact={false} /></div>)}
        </div>
      )}
    </section>
  );
}

const STATUS = { open: "Not closed yet", final: "Holders can collect", cancelled: "Taken back", closed: "Ended" };

function PayoutCard({ d }: { d: Payout }) {
  const tx = useTx();
  const decide = useDecide();
  const [note, setNote] = useState("");
  const full = Math.round(d.allocated * 1e6) === Math.round(d.total * 1e6);
  /** The plan is the same every time, so it can go on where it stopped; naming a holder again only replaces a share. */
  const allocate = async () => {
    let shares: Plan["shares"] = [];
    if (!(await decide(async () => void (shares = (await planOf(d.slug, d.tokenId, d.level, Math.round(d.total * 1e6))).shares), "Shares worked out"))) return;
    let done = Math.round(d.allocated * 1e6);
    while (shares.length && shares[0].mutez <= done) done -= shares.shift()!.mutez;
    for (let i = 0; i < shares.length; i += PER_OPERATION) {
      setNote(`${i} of ${shares.length} shares set`);
      if (!(await tx.run("Shares set", allocateRent(d.rentContract, d.id, shares.slice(i, i + PER_OPERATION))))) break;
    }
    setNote("");
    invalidate("/v1/admin/rent");
  };
  return (
    <div className="panel p-5 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
      <div className="flex-1 min-w-56">
        <div className="font-semibold">{d.name}, {d.period}</div>
        <div className="text-[13px] text-muted">Paid in {day(d.at)} to {shortAddr(d.rentContract)}, for holders at block {d.level.toLocaleString("en-US")}</div>
      </div>
      <div><Tez v={d.allocated} compact={false} /> <span className="text-muted">of</span> <Tez v={d.total} compact={false} /> <span className="text-muted">shared out</span></div>
      <span className="text-muted">{note || STATUS[d.status]}</span>
      {d.status === "open" && <button className="btn btn-ghost" disabled={tx.busy} onClick={async () => (await tx.run("Payment taken back", cancelRent(d.rentContract, d.id))) && invalidate("/v1/admin/rent")}>Take it back</button>}
      {d.status === "open" && (full ? (
        <button className="btn btn-primary" disabled={tx.busy} onClick={async () => (await tx.run("Holders can collect now", finalizeRent(d.rentContract, d.id))) && invalidate("/v1/admin/rent")}>{tx.label ?? "Close it"}</button>
      ) : (
        <button className="btn btn-primary" disabled={tx.busy} onClick={allocate}>{tx.label ?? "Set the shares"}</button>
      ))}
    </div>
  );
}

/* ----------------------------------------------------- A new collection */

const START = { contract: "", slug: "", name: "", category: "estate", creator: "", creatorAddr: "", description: "", royaltyPct: "0", cover: "" };
const HOME = { location: "", type: "", spv: "", distributions: "Quarterly, in tez", valuationUsd: "", unitPriceUsd: "", totalUnits: "", minInvestUsd: "0", targetYield: "", occupancy: "", lat: "", lng: "" };

export function AddCollection() {
  const decide = useDecide();
  const [f, setF] = useState(START);
  const [h, setH] = useState(HOME);
  const [g, setG] = useState({ game: "", utility: "" });
  const text = (k: keyof typeof START, label: string, hint = "", className = "") => <Field key={k} label={label} className={className}><input className="input mt-2" placeholder={hint} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>;
  const home = (k: keyof typeof HOME, label: string, hint = "") => <Field key={k} label={label}><input className="input mt-2" placeholder={hint} value={h[k]} onChange={(e) => setH({ ...h, [k]: e.target.value })} /></Field>;
  const save = async () => {
    const { lat, lng, location, type, spv, distributions, ...figures } = h;
    const body = {
      ...f,
      royaltyPct: Number(f.royaltyPct),
      ...(f.category === "estate" ? { estate: { location, type, spv, distributions, ...Object.fromEntries(Object.entries(figures).map(([k, v]) => [k, Number(v)])), ...(lat && lng ? { at: { lat: Number(lat), lng: Number(lng) } } : {}) } } : {}),
      ...(f.category === "games" ? { game: g } : {}),
    };
    if (await decide(() => api.adminCollection(body), `${f.name} added`)) {
      setF(START);
      setH(HOME);
    }
  };
  return (
    <section className="panel p-6 max-w-4xl">
      <h2 className="font-semibold text-lg">Show a contract on the site</h2>
      <p className="text-[13px] text-muted mt-1">For a token contract that is already on the chain. Its tokens, holders and sales appear once the indexer has read them.</p>
      <div className="mt-4 grid sm:grid-cols-2 gap-3">
        {text("contract", "Contract address", "KT1…")}
        <Field label="Category"><select className="input mt-2" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="estate">Property</option><option value="games">Game items</option><option value="art">Art</option></select></Field>
        {text("name", "Name")}
        {text("slug", "Short name in the address", "riverside-commons")}
        {text("creator", "Issuer or creator")}
        {text("creatorAddr", "Their Tezos address", "tz1…")}
        {text("royaltyPct", "Creator earnings (%)")}
        {text("cover", "Banner picture", "Photo number or IPFS file")}
        {text("description", "Description", "", "sm:col-span-2")}
        {f.category === "estate" && [
          home("location", "Place", "Austin, Texas"), home("type", "Type of property", "Multifamily"), home("spv", "SPV legal name"), home("distributions", "Payouts"),
          home("valuationUsd", "Valuation ($)"), home("unitPriceUsd", "Price of a unit ($)"), home("totalUnits", "Units"), home("minInvestUsd", "Smallest purchase ($)"),
          home("targetYield", "Target yield (%)"), home("occupancy", "Occupancy (%)"), home("lat", "Latitude, for the map"), home("lng", "Longitude, for the map"),
        ]}
        {f.category === "games" && <>
          <Field label="Game"><input className="input mt-2" value={g.game} onChange={(e) => setG({ ...g, game: e.target.value })} /></Field>
          <Field label="What the items do"><input className="input mt-2" value={g.utility} onChange={(e) => setG({ ...g, utility: e.target.value })} /></Field>
        </>}
      </div>
      <button className="btn btn-primary mt-5" disabled={!f.contract || !f.slug || !f.name} onClick={save}>Add it</button>
    </section>
  );
}
