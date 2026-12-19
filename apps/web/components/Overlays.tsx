"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Info, Loader2, ShieldCheck, ShoppingBag, Trash2, X } from "lucide-react";
import Artwork from "./Artwork";
import { Modal, Tez, Usd } from "./ui";
import { useCatalog, useItems } from "@/lib/catalog";
import type { Collection, Item } from "@/lib/data";
import { useStore } from "@/lib/store";

interface Line {
  c: Collection;
  it: Item;
}

/** Cart or checkout lines, with current prices. */
function useLines(keys: string[]): { lines: Line[]; loading: boolean } {
  const s = useStore();
  const { bySlug } = useCatalog();
  const { items, loading } = useItems(keys);
  return { loading, lines: items.flatMap((raw) => {
    const c = bySlug.get(raw.slug);
    return c ? [{ c, it: s.view(raw) }] : [];
  }) };
}

/* ----------------------------------------------------------------- KYC -- */
const KYC_STEPS = ["Identity check", "Accreditation and jurisdiction", "Add address to the FA2 transfer allowlist"];

export function KycModal() {
  const s = useStore();
  const [step, setStep] = useState(-1);
  useEffect(() => {
    if (!s.kycOpen) setStep(-1);
  }, [s.kycOpen]);
  useEffect(() => {
    if (step < 0 || step >= KYC_STEPS.length) return;
    const t = setTimeout(() => setStep(step + 1), 900);
    return () => clearTimeout(t);
  }, [step]);
  useEffect(() => {
    if (step === KYC_STEPS.length) {
      s.setVerified(true);
      s.toast({ title: "Investor verification complete", body: "Your address can now hold property interests.", tone: "ok" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  const done = step >= KYC_STEPS.length;
  return (
    <Modal open={s.kycOpen} onClose={() => s.setKycOpen(false)} title="Verify to hold property interests">
      <p className="text-sm text-muted -mt-1 mb-5">
        Property lots are FA2 membership interests in a Delaware SPV. Their transfer rules only let verified addresses hold them, and verification is done once per address.
      </p>
      <ol className="space-y-2">
        {KYC_STEPS.map((label, i) => {
          const st = step > i ? "done" : step === i ? "busy" : "todo";
          return (
            <li key={label} className="flex items-center gap-3 p-3 rounded-xl border border-line">
              <span className={`w-7 h-7 rounded-full grid place-items-center text-[12px] font-semibold ${st === "done" ? "bg-mint text-bg" : "bg-card-2 text-muted"}`}>
                {st === "done" ? <Check className="w-4 h-4" /> : st === "busy" ? <Loader2 className="w-4 h-4 spin" /> : i + 1}
              </span>
              <span className={`text-sm ${st === "todo" ? "text-muted" : ""}`}>{label}</span>
            </li>
          );
        })}
      </ol>
      {done ? (
        <button className="btn btn-primary w-full mt-5" onClick={() => s.setKycOpen(false)}>
          <ShieldCheck className="w-4 h-4" /> Continue
        </button>
      ) : (
        <button className="btn btn-primary w-full mt-5" disabled={step >= 0} onClick={() => s.requireWallet(() => setStep(0))}>
          {step >= 0 ? "Verifying…" : "Start verification"}
        </button>
      )}
      <p className="text-[11px] text-dim mt-3">In production this is handled by a regulated KYC provider. Personal data stays off-chain, and only an allowlist flag is written to the chain.</p>
    </Modal>
  );
}

/* ---------------------------------------------------------------- Cart -- */
export function CartDrawer() {
  const s = useStore();
  const { lines } = useLines(s.cart);
  const total = lines.reduce((a, l) => a + (l.it.price ?? 0), 0);
  if (!s.cartOpen) return null;
  return (
    <div className="fixed inset-0 z-[60]">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => s.setCartOpen(false)} />
      <aside className="absolute right-0 top-0 bottom-0 w-full sm:w-[420px] bg-card border-l border-line-2 flex flex-col rise">
        <div className="flex items-center justify-between px-5 h-16 border-b border-line">
          <div className="display text-xl font-semibold flex items-center gap-2">
            Cart <span className="text-muted text-base num">{lines.length}</span>
          </div>
          <div className="flex items-center gap-1">
            {lines.length > 0 && (
              <button onClick={s.clearCart} className="text-[13px] text-muted hover:text-fg px-2">
                Clear all
              </button>
            )}
            <button onClick={() => s.setCartOpen(false)} className="w-9 h-9 grid place-items-center rounded-full hover:bg-card-2" aria-label="Close">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          {lines.length === 0 ? (
            <div className="h-full grid place-items-center text-center px-8">
              <div>
                <ShoppingBag className="w-10 h-10 mx-auto text-dim" />
                <div className="mt-3 font-semibold">Your cart is empty</div>
                <p className="text-sm text-muted mt-1">Add items from any collection. You can buy property lots, game items and art in one transaction.</p>
              </div>
            </div>
          ) : (
            lines.map(({ c, it }) => (
              <div key={it.key} className="group flex items-center gap-3 p-2 rounded-xl hover:bg-card-2">
                <Link href={`/item/${it.slug}/${it.id}`} onClick={() => s.setCartOpen(false)} className="w-14 h-14 rounded-lg overflow-hidden shrink-0">
                  <Artwork w={64} style={c.style} seed={it.seed} photo={it.photo} palette={c.palette} hint={it.traits[0]?.value} className="w-full h-full" />
                </Link>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium truncate">{it.name}</div>
                  <div className="text-[12px] text-dim truncate">{c.name}</div>
                </div>
                <div className="text-right">
                  <Tez v={it.price} className="text-sm font-semibold" />
                  <button onClick={() => s.removeFromCart(it.key)} className="block ml-auto mt-1 text-dim hover:text-rose" aria-label="Remove">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
        {lines.length > 0 && (
          <div className="border-t border-line p-5 space-y-3">
            <div className="flex justify-between items-baseline">
              <span className="text-muted text-sm">Total</span>
              <span className="text-right">
                <Tez v={total} compact={false} className="text-xl font-semibold" />
                <span className="block text-[12px] text-dim num"><Usd v={total} compact={false} /></span>
              </span>
            </div>
            <button className="btn btn-primary w-full h-12 text-[15px]" onClick={() => s.requireWallet(() => s.startCheckout(s.cart))}>
              Complete purchase
            </button>
          </div>
        )}
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------ Checkout -- */
type Phase = "review" | "busy" | "done";

export function CheckoutModal() {
  const s = useStore();
  const [phase, setPhase] = useState<Phase>("review");
  const [bought, setBought] = useState<Line[]>([]);
  const all = useLines(s.checkout ?? []);
  const lines = all.lines.filter((l) => l.it.price != null);
  const subtotal = lines.reduce((a, l) => a + l.it.price!, 0);
  const needsKyc = lines.some((l) => l.c.category === "estate") && !s.verified;
  const royalties = lines.reduce((a, l) => a + l.it.price! * (l.c.royalty / 100), 0);

  useEffect(() => {
    if (s.checkout) setPhase("review");
  }, [s.checkout]);

  useEffect(() => {
    if (phase !== "busy") return;
    const t = setTimeout(() => {
      setBought(lines);
      s.completePurchase(lines.map((l) => l.it.key));
      setPhase("done");
    }, 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const close = () => phase !== "busy" && s.closeCheckout();

  return (
    <Modal open={!!s.checkout} onClose={close} title={phase === "done" ? "Demo purchase saved" : lines.length > 1 ? `Buy ${lines.length} items` : "Complete purchase"}>
      {phase === "done" ? (
        <div className="text-center">
          <div className="flex justify-center -space-x-6 my-2">
            {bought.slice(0, 4).map(({ c, it }, i) => (
              <div key={it.key} className="w-24 h-24 rounded-2xl overflow-hidden ring-4 ring-card" style={{ transform: `rotate(${(i - 1.5) * 6}deg)` }}>
                <Artwork w={96} style={c.style} seed={it.seed} photo={it.photo} palette={c.palette} hint={it.traits[0]?.value} className="w-full h-full" />
              </div>
            ))}
          </div>
          <CheckCircle2 className="w-9 h-9 text-mint mx-auto mt-4" />
          <p className="text-sm text-muted mt-2">
            {bought.length > 1 ? "These items are" : "This item is"} sample data, so nothing was sent to Tezos and no tez moved. Your profile shows the result in this browser.
          </p>
          <div className="grid grid-cols-2 gap-2 mt-5">
            <button className="btn btn-ghost" onClick={s.closeCheckout}>
              Keep browsing
            </button>
            <Link href="/profile" className="btn btn-primary" onClick={s.closeCheckout}>
              View in profile
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="space-y-1 max-h-56 overflow-y-auto -mx-2 px-2">
            {lines.map(({ c, it }) => (
              <div key={it.key} className="flex items-center gap-3 py-2">
                <div className="w-12 h-12 rounded-lg overflow-hidden shrink-0">
                  <Artwork w={56} style={c.style} seed={it.seed} photo={it.photo} palette={c.palette} hint={it.traits[0]?.value} className="w-full h-full" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium truncate">{it.name}</div>
                  <div className="text-[12px] text-dim truncate">{c.name}</div>
                </div>
                <Tez v={it.price} className="text-sm font-semibold" />
              </div>
            ))}
          </div>
          <div className="mt-4 rounded-2xl border border-line p-4 space-y-2 text-sm">
            <Row k="Subtotal">
              <Tez v={subtotal} compact={false} />
            </Row>
            <Row k="Creator royalties (included)" dim>
              <Tez v={+royalties.toFixed(2)} compact={false} />
            </Row>
            <div className="h-px bg-line my-1" />
            <Row k={<span className="font-semibold">You pay</span>}>
              <span className="text-right">
                <Tez v={+subtotal.toFixed(6)} compact={false} className="font-semibold text-base" />
                <span className="block text-[11px] text-dim num"><Usd v={subtotal} compact={false} /></span>
              </span>
            </Row>
          </div>
          {needsKyc ? (
            <div className="mt-4 rounded-2xl border border-sand/40 bg-sand/10 p-4">
              <div className="flex gap-2 text-sm">
                <AlertTriangle className="w-4 h-4 text-sand shrink-0 mt-0.5" />
                <span>Your cart includes property interests, and only verified investors can hold them under the token&apos;s transfer rules.</span>
              </div>
              <button className="btn btn-primary w-full mt-3" onClick={() => s.setKycOpen(true)}>
                <ShieldCheck className="w-4 h-4" /> Verify now
              </button>
            </div>
          ) : (
            <>
              {lines.length > 0 && (
                <p className="mt-4 rounded-xl bg-card-2 p-3 text-[13px] text-muted">Demo listing: the purchase is simulated in this browser and your wallet is not asked to sign.</p>
              )}
              <button className="btn btn-primary w-full h-12 mt-4 text-[15px]" disabled={phase !== "review" || lines.length === 0} onClick={() => setPhase("busy")}>
                {phase === "busy" || all.loading ? <Loader2 className="w-4 h-4 spin" /> : lines.length === 0 ? "No longer for sale" : "Confirm demo purchase"}
              </button>
            </>
          )}
        </>
      )}
    </Modal>
  );
}

function Row({ k, children, dim }: { k: React.ReactNode; children: React.ReactNode; dim?: boolean }) {
  return (
    <div className={`flex justify-between items-start gap-4 ${dim ? "text-dim text-[13px]" : ""}`}>
      <span className={dim ? "" : "text-muted"}>{k}</span>
      {children}
    </div>
  );
}

/* -------------------------------------------------------------- Toasts -- */
export function Toasts() {
  const s = useStore();
  return (
    <div className="fixed z-[80] bottom-4 left-4 right-4 sm:left-auto sm:w-96 space-y-2 pointer-events-none">
      {s.toasts.map((t) => (
        <div key={t.id} className="rise pointer-events-auto panel shadow-2xl p-4 flex gap-3 items-start">
          <span className={`w-6 h-6 rounded-full grid place-items-center shrink-0 ${t.tone === "ok" ? "bg-mint/15 text-mint" : t.tone === "warn" ? "bg-sand/15 text-sand" : "bg-card-2 text-muted"}`}>
            {t.tone === "ok" ? <Check className="w-3.5 h-3.5" /> : <Info className="w-3.5 h-3.5" />}
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium">{t.title}</div>
            {t.body && <div className="text-[13px] text-muted mt-0.5">{t.body}</div>}
          </div>
          <button onClick={() => s.dismiss(t.id)} className="text-dim hover:text-fg" aria-label="Dismiss">
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
