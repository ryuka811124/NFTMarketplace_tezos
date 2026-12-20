"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BadgeCheck, Flag } from "lucide-react";
import { Modal, Stat } from "@/components/ui";
import { api, type MyCase, type Reputation, type Target } from "@/lib/api";
import { fmtNum } from "@/lib/data";
import { useStore } from "@/lib/store";
import { invalidate, useApi } from "@/lib/use-api";

export const REASONS: Record<string, string> = {
  stolen: "Stolen work",
  copyright: "Copyright claim",
  scam: "Scam or phishing",
  offensive: "Offensive or illegal",
  other: "Something else",
  badge: "Verified badge",
  property: "New property",
};

/** Text and links for our team, sent by `send`. */
function CaseForm({ title, intro, reasons, hint, done, onClose, send }: {
  title: string;
  intro: string;
  reasons?: string[];
  hint: string;
  done: string;
  onClose: () => void;
  send: (b: { reason: string; details: string; links: string[] }) => Promise<unknown>;
}) {
  const { toast } = useStore();
  const [reason, setReason] = useState(reasons?.[0] ?? "");
  const [details, setDetails] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await send({ reason, details: details.trim(), links: link.trim() ? [link.trim()] : [] });
      invalidate("/v1/me/cases");
      toast({ title: done, body: "You will get a notification when our team has decided.", tone: "ok" });
      onClose();
    } catch (err) {
      toast({ title: "Not sent", body: err instanceof Error ? err.message : undefined, tone: "warn" });
    }
    setBusy(false);
  };
  return (
    <Modal open onClose={onClose} title={title}>
      <p className="text-sm text-muted -mt-1 mb-4">{intro}</p>
      {reasons && (
        <div className="flex flex-wrap gap-2 mb-4">
          {reasons.map((r) => <button key={r} className="chip" data-on={r === reason} onClick={() => setReason(r)}>{REASONS[r]}</button>)}
        </div>
      )}
      <textarea className="input h-28 py-2.5 resize-none" maxLength={2000} placeholder={hint} aria-label="Details" value={details} onChange={(e) => setDetails(e.target.value)} />
      <input className="input mt-3" type="url" placeholder="https:// link that proves it (optional)" aria-label="Link" value={link} onChange={(e) => setLink(e.target.value)} />
      <button className="btn btn-primary w-full h-12 mt-5" disabled={busy} onClick={submit}>Send</button>
    </Modal>
  );
}

export function ReportButton({ target, name }: { target: Target; name: string }) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="inline-flex items-center gap-1.5 hover:text-fg" onClick={() => store.requireSignIn(() => setOpen(true))}>
        <Flag className="w-3.5 h-3.5" /> Report
      </button>
      {open && (
        <CaseForm
          title={`Report ${name}`}
          intro="Our team reads every report. The other side does not learn who sent it."
          reasons={["stolen", "copyright", "scam", "offensive", "other"]}
          hint="What is wrong, and how do you know?"
          done="Report sent"
          onClose={() => setOpen(false)}
          send={(b) => api.report({ target, ...b })}
        />
      )}
    </>
  );
}

export function VerifyButton({ slug, name, button = false }: { slug?: string; name: string; button?: boolean }) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={button ? "btn btn-soft" : "inline-flex items-center gap-1.5 text-brand"} onClick={() => store.requireSignIn(() => setOpen(true))}>
        <BadgeCheck className="w-4 h-4" /> Ask for a badge
      </button>
      {open && (
        <CaseForm
          title="Ask for a verified badge"
          intro={`For ${name}. Say who you are and link to a page you control that names your Tezos address.`}
          hint="Who are you, and what do you make or issue?"
          done="Request sent"
          onClose={() => setOpen(false)}
          send={({ details, links }) => api.askVerified({ slug, details, links })}
        />
      )}
    </>
  );
}

const STATUS = { open: "Waiting for our team", upheld: "Accepted", rejected: "Turned down" };

/** What this account reported or asked for. */
export function MyCases() {
  const rows = useApi<{ cases: MyCase[] }>("/v1/me/cases").data?.cases ?? [];
  if (!rows.length) return null;
  return (
    <div className="mt-4 divide-y divide-line">
      {rows.map((c) => {
        const t = c.target;
        const href = c.kind === "issuer" ? "/create?type=estate" : t.address ? `/profile/${t.address}` : t.tokenId == null ? `/collection/${t.slug}` : `/item/${t.slug}/${t.tokenId}`;
        return (
          <div key={c.id} className="py-3 text-sm flex items-start justify-between gap-4">
            <div>
              <Link href={href} className="font-medium hover:text-brand">{REASONS[c.reason] ?? c.reason}</Link>
              {c.note && <div className="text-[13px] text-muted">{c.note}</div>}
            </div>
            <span className="text-muted shrink-0">{STATUS[c.status]}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Facts that help to judge an address. */
export function ReputationPanel({ address }: { address: string }) {
  const r = useApi<Reputation>(`/v1/accounts/${address}/reputation`, { ttl: 60_000 }).data;
  const [now, setNow] = useState(0);
  useEffect(() => setNow(Date.now()), []);
  if (!r || !now) return null;
  const since = r.firstSeen ?? r.activeHereSince;
  const days = since ? Math.floor((now - Date.parse(since)) / 86_400_000) : null;
  const age = days == null ? "Unknown" : days >= 730 ? `${Math.floor(days / 365)} years` : days >= 60 ? `${Math.floor(days / 30)} months` : `${days} days`;
  return (
    <div className="mt-6 panel p-5">
      {r.blocked && <p className="text-sm text-rose font-medium mb-4">This address may not use Terrastra. Its listings and offers are hidden.</p>}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-5">
        <Stat label={r.firstSeen ? "Wallet age" : "Active here for"}><span className="num">{age}</span></Stat>
        <Stat label="Sold"><span className="num">{fmtNum(r.sold)}</span></Stat>
        <Stat label="Bought"><span className="num">{fmtNum(r.bought)}</span></Stat>
        <Stat label="Traded with"><span className="num">{fmtNum(r.partners)}</span> <span className="text-[12px] text-dim">{r.partners === 1 ? "address" : "addresses"}</span></Stat>
        <Stat label="Verified collections"><span className="num">{r.verifiedCollections}</span></Stat>
        <Stat label="Upheld reports"><span className={`num ${r.upheldReports ? "text-rose" : ""}`}>{r.upheldReports}</span></Stat>
      </div>
      {r.excludedSales > 0 && <p className="text-[13px] text-muted mt-4">{r.excludedSales} {r.excludedSales === 1 ? "sale is" : "sales are"} left out of these figures by our automatic checks.</p>}
    </div>
  );
}
