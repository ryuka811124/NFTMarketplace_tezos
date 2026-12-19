"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Modal, Tez, Usd } from "@/components/ui";
import { get } from "@/lib/api";
import { list, offer, transfer } from "@/lib/calls";
import { useCatalog } from "@/lib/catalog";
import type { Collection, Item } from "@/lib/data";
import { useStore } from "@/lib/store";
import { useTx } from "@/lib/use-tx";

const DAYS = [1, 3, 7, 30];
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000);
const num = (s: string) => s.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1");

function AmountInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="relative mt-2">
      <input className="input h-12 text-lg pr-16 num" value={value} onChange={(e) => onChange(num(e.target.value))} inputMode="decimal" aria-label={label} />
      <span className="absolute right-4 top-1/2 -translate-y-1/2 text-muted text-sm">XTZ</span>
    </div>
  );
}

function Expiry({ days, onChange }: { days: number; onChange: (d: number) => void }) {
  return (
    <>
      <div className="label block mt-5">Expires in</div>
      <div className="mt-2 grid grid-cols-4 gap-2">
        {DAYS.map((d) => (
          <button key={d} className="chip justify-center" data-on={days === d} onClick={() => onChange(d)}>
            {d === 1 ? "1 day" : `${d} days`}
          </button>
        ))}
      </div>
    </>
  );
}

const Submit = ({ busy, label, disabled, onClick, children }: { busy: boolean; label: string | null; disabled?: boolean; onClick: () => void; children: React.ReactNode }) => (
  <button className="btn btn-primary w-full h-12 mt-5" disabled={busy || disabled} onClick={onClick}>
    {busy ? (
      <>
        <Loader2 className="w-4 h-4 spin" /> {label}
      </>
    ) : (
      children
    )}
  </button>
);

const DemoNote = () => <div className="mt-5 rounded-xl bg-card-2 p-3 text-[12px] text-muted">This is demo data, so this is saved in your browser only and your wallet is not asked to sign.</div>;

/** Bid on one item, on every item with the chosen traits, or on any item of the collection. */
export function OfferModal({ open, onClose, c, item, traits }: { open: boolean; onClose: () => void; c: Collection; item?: Item; traits?: Record<string, string[]> }) {
  const store = useStore();
  const tx = useTx();
  const { marketplace } = useCatalog().config.contracts;
  const [amt, setAmt] = useState("");
  const [days, setDays] = useState(7);
  useEffect(() => {
    if (open) setAmt(String(+((item?.price ?? c.floor) * 0.92).toFixed(2)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const v = parseFloat(amt) || 0;
  const real = c.onChain;
  const chosen = Object.entries(traits ?? {}).filter(([, vs]) => vs.length);
  const criteria = chosen.map(([type, vs]) => `${type}: ${vs.join(" or ")}`).join(", ").slice(0, 100);
  const target = item?.name ?? (criteria ? `any ${c.name} item with ${criteria}` : `any item of ${c.name}`);

  const submit = async () => {
    if (!real) {
      if (item) store.placeOffer({ key: item.key, amount: v, expires: days === 1 ? "1 day" : `${days} days` });
      store.toast({ title: "Demo offer saved", body: `${v} XTZ on ${target}`, tone: "ok" });
      return onClose();
    }
    let tokenIds: number[] | undefined;
    if (!item && chosen.length) {
      const q = chosen.flatMap(([type, vs]) => vs.map((x) => `trait=${encodeURIComponent(`${type}:${x}`)}`)).join("&");
      const found = await get<{ ids: number[]; total: number }>(`/v1/collections/${c.slug}/token-ids?${q}`).catch(() => null);
      if (!found?.ids.length) return store.toast({ title: "No items match", body: "Change the traits and try again.", tone: "warn" });
      if (found.total > 500) return store.toast({ title: "Too many items", body: "A trait offer covers at most 500 items. Add another trait to narrow it.", tone: "warn" });
      tokenIds = found.ids;
    }
    const ok = await tx.run(`Offer of ${v} XTZ placed`, offer(marketplace!, { fa2: c.contract, price: v, expiry: inDays(days), tokenId: item?.id, tokenIds, criteria: tokenIds ? criteria : "" }));
    if (ok) onClose();
  };

  return (
    <Modal open={open} onClose={() => !tx.busy && onClose()} title="Make an offer">
      <div className="text-sm text-muted -mt-1 mb-4">
        on <span className="text-fg">{target}</span>
      </div>
      <div className="label">Offer amount</div>
      <AmountInput value={amt} onChange={setAmt} label="Offer amount in tez" />
      <div className="mt-2 flex justify-between text-[12px] text-dim num">
        <span><Usd v={v} compact={false} /></span>
        <span>Floor <Tez v={c.floor} /></span>
      </div>
      <div className="mt-2 flex gap-2">
        {[0.9, 0.95, 1].map((p) => (
          <button key={p} className="chip" onClick={() => setAmt(String(+(c.floor * p).toFixed(2)))}>
            {p === 1 ? "Floor" : `${p * 100}% of floor`}
          </button>
        ))}
      </div>
      <Expiry days={days} onChange={setDays} />
      {real ? (
        <div className="mt-5 rounded-xl bg-card-2 p-3 text-[12px] text-muted">
          The marketplace contract holds the offered tez until a holder accepts. You can withdraw the offer and get the tez back at any time, even after it expires.
        </div>
      ) : (
        <DemoNote />
      )}
      <Submit busy={tx.busy} label={tx.label} disabled={v <= 0 || (real && (v > (store.wallet?.balance ?? 0) || !marketplace))} onClick={submit}>
        {real && v > (store.wallet?.balance ?? 0) ? "Not enough tez in this wallet" : real ? "Place offer" : "Save demo offer"}
      </Submit>
    </Modal>
  );
}

export function ListModal({ open, onClose, c, item, held }: { open: boolean; onClose: () => void; c: Collection; item: Item; held: number }) {
  const store = useStore();
  const tx = useTx();
  const { feeBps, contracts } = useCatalog().config;
  const [amt, setAmt] = useState(String(c.floor || ""));
  const [units, setUnits] = useState(1);
  const [days, setDays] = useState(30);
  const v = parseFloat(amt) || 0;
  const gross = v * units;
  const fee = gross * (feeBps / 10_000);
  const roy = gross * (c.royalty / 100);

  const submit = async () => {
    if (!c.onChain) {
      store.list(item.key, v);
      store.toast({ title: "Demo listing saved", body: `${v} XTZ`, tone: "ok" });
      return onClose();
    }
    const ok = await tx.run(
      `${item.name} is for sale`,
      list(contracts.marketplace!, { fa2: c.contract, tokenId: item.id, owner: store.wallet!.address, price: v, amount: units, expiry: inDays(days) }),
    );
    if (ok) onClose();
  };

  return (
    <Modal open={open} onClose={() => !tx.busy && onClose()} title="List for sale">
      <div className="label">Price{held > 1 ? " per unit" : ""}</div>
      <AmountInput value={amt} onChange={setAmt} label="Price in tez" />
      <div className="mt-2 flex gap-2">
        <button className="chip" onClick={() => setAmt(String(c.floor))}>Floor</button>
        <button className="chip" onClick={() => setAmt(String(+(c.floor * 1.1).toFixed(2)))}>+10%</button>
      </div>
      {held > 1 && (
        <label className="block mt-4">
          <span className="label">Units (you hold {held})</span>
          <input type="number" min={1} max={held} value={units} onChange={(e) => setUnits(Math.max(1, Math.min(held, Math.floor(+e.target.value) || 1)))} className="input num mt-2" />
        </label>
      )}
      {c.onChain && <Expiry days={days} onChange={setDays} />}
      <div className="mt-5 rounded-2xl border border-line p-4 space-y-2 text-sm">
        <div className="flex justify-between"><span className="text-muted">Listing total</span><Tez v={gross} compact={false} /></div>
        <div className="flex justify-between"><span className="text-muted">Marketplace fee ({feeBps / 100}%)</span><span className="num">−{fee.toFixed(2)}</span></div>
        <div className="flex justify-between"><span className="text-muted">Creator earnings ({c.royalty}%)</span><span className="num">−{roy.toFixed(2)}</span></div>
        <div className="h-px bg-line" />
        <div className="flex justify-between font-semibold"><span>You receive</span><Tez v={+(gross - fee - roy).toFixed(2)} compact={false} /></div>
      </div>
      {c.onChain ? (
        <p className="mt-4 text-[12px] text-muted">The item stays in your wallet until it sells. You allow the marketplace contract to move it when a buyer pays this price.</p>
      ) : (
        <DemoNote />
      )}
      <Submit busy={tx.busy} label={tx.label} disabled={v <= 0 || (c.onChain && !contracts.marketplace)} onClick={submit}>
        {c.onChain ? "List for sale" : "Save demo listing"}
      </Submit>
    </Modal>
  );
}

const ADDRESS = /^(tz[1-4]|KT1)[1-9A-HJ-NP-Za-km-z]{33}$/;

export function TransferModal({ open, onClose, c, item, held }: { open: boolean; onClose: () => void; c: Collection; item: Item; held: number }) {
  const store = useStore();
  const tx = useTx();
  const [to, setTo] = useState("");
  const [units, setUnits] = useState(1);
  const submit = async () => {
    const ok = await tx.run(`${item.name} sent`, transfer(c.contract, { from: store.wallet!.address, to, tokenId: item.id, amount: units }));
    if (ok) onClose();
  };
  return (
    <Modal open={open} onClose={() => !tx.busy && onClose()} title="Send to another wallet">
      <label className="block">
        <span className="label">Receiving address</span>
        <input className="input num mt-2" value={to} onChange={(e) => setTo(e.target.value.trim())} placeholder="tz1…" spellCheck={false} />
      </label>
      {held > 1 && (
        <label className="block mt-4">
          <span className="label">Units (you hold {held})</span>
          <input type="number" min={1} max={held} value={units} onChange={(e) => setUnits(Math.max(1, Math.min(held, Math.floor(+e.target.value) || 1)))} className="input num mt-2" />
        </label>
      )}
      <p className="mt-4 text-[12px] text-muted">A transfer cannot be undone. Check the address with the person who gave it to you{c.estate ? ". Property units can only go to verified addresses" : ""}.</p>
      <Submit busy={tx.busy} label={tx.label} disabled={!ADDRESS.test(to) || to === store.wallet?.address} onClick={submit}>
        Send
      </Submit>
    </Modal>
  );
}
