"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Info, Loader2, ShieldCheck, ShoppingBag, Trash2, X } from "lucide-react";
import Artwork from "./Artwork";
import { Modal, Tez, Usd } from "./ui";
import { api, type Investor, type MyKyc } from "@/lib/api";
import { useCatalog, useItems } from "@/lib/catalog";
import type { Collection, Item } from "@/lib/data";
import { buy } from "@/lib/calls";
import { useStore } from "@/lib/store";
import { explorerUrl } from "@/lib/tx";
import { useApi } from "@/lib/use-api";
import { useTx } from "@/lib/use-tx";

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

/** Keeps what the browser knows of the investor check up to date, and shows the dialog. */
export function KycModal() {
  const s = useStore();
  const { registry } = useCatalog().config.contracts;
  const investor = useApi<Investor>(registry && s.wallet ? `/v1/accounts/${s.wallet.address}/investor` : null, { every: 60_000 }).data;
  const { verified, setVerified } = s;
  useEffect(() => {
    if (investor && investor.verified !== verified) setVerified(investor.verified);
  }, [investor, verified, setVerified]);
  return registry ? <RealKyc /> : <DemoKyc />;
}

function RealKyc() {
  const s = useStore();
  const signedIn = !!s.wallet?.signedIn;
  const { data, refresh } = useApi<MyKyc>(s.kycOpen && signedIn ? "/v1/me/kyc" : null, { ttl: 0, every: 15_000 });
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      const { url } = await api.kycStart();
      if (url) return window.location.assign(url);
      refresh();
    } catch (err) {
      s.toast({ title: "Not started", body: err instanceof Error ? err.message : undefined, tone: "warn" });
    }
    setBusy(false);
  };
  const { check, investor, provider } = data ?? {};
  const until = investor?.expiresAt && new Date(investor.expiresAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const status = !signedIn || !data ? null
    : investor!.verified ? { tone: "ok", title: "You are verified", body: until ? `Your address can hold property units until ${until}.` : "Your address can hold property units." }
    : check?.status === "pending" ? { tone: "wait", title: "Your check is open", body: provider === "persona" ? "Finish it with the identity service. If you did already, the answer comes here by itself." : "Our team will contact you and decide. You get a notification." }
    : check?.status === "approved" && !check.registered && !investor!.expiresAt ? { tone: "wait", title: "You passed", body: "Your address is being added to the registry on Tezos. This can take some minutes." }
    : check?.status === "rejected" ? { tone: "no", title: "You did not pass the last check", body: "You can ask for a new one." }
    : check ? { tone: "no", title: "Your check is no longer valid", body: "Ask for a new one to hold property units." }
    : null;
  const canStart = !status || status.tone === "no" || (check?.status === "pending" && provider === "persona");
  return (
    <Modal open={s.kycOpen} onClose={() => s.setKycOpen(false)} title="Verify to hold property interests">
      <p className="text-sm text-muted -mt-1 mb-5">
        Property units can only be held by addresses that passed an investor check. The check is done once per address and has to be renewed when it runs out.
      </p>
      {status && (
        <div role="status" className="rounded-xl bg-card-2 p-4 mb-1 flex gap-3">
          {status.tone === "ok" ? <ShieldCheck className="w-5 h-5 text-mint shrink-0" /> : status.tone === "wait" ? <Info className="w-5 h-5 text-brand shrink-0" /> : <AlertTriangle className="w-5 h-5 text-rose shrink-0" />}
          <div><div className="font-semibold text-sm">{status.title}</div><div className="text-[13px] text-muted mt-0.5">{status.body}</div></div>
        </div>
      )}
      {canStart ? (
        <button className="btn btn-primary w-full mt-4" disabled={busy || (signedIn && !data)} onClick={() => s.requireSignIn(start)}>{busy ? "Opening…" : check?.status === "pending" ? "Continue the check" : "Start verification"}</button>
      ) : (
        <button className="btn btn-primary w-full mt-4" onClick={() => s.setKycOpen(false)}>Close</button>
      )}
      <p className="text-[11px] text-dim mt-3">{provider === "persona" ? "Persona checks your identity documents. " : ""}Terrastra keeps the result, not your documents. Only your address, a level and an end date are written to the chain.</p>
    </Modal>
  );
}

function DemoKyc() {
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
      <p className="text-[11px] text-dim mt-3">This site has no investor registry set up, so this check is a demonstration. Nobody is checked, and nothing is written to the chain.</p>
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

/** A listing on the Terrastra contract. Anything else is demo data. */
const isReal = (l: Line, market: string | null) => !!market && l.it.listing?.marketplace === market;

export function CheckoutModal() {
  const s = useStore();
  const [phase, setPhase] = useState<Phase>("review");
  const [bought, setBought] = useState<Line[]>([]);
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [op, setOp] = useState<string | null>(null);
  const tx = useTx();
  const { marketplace: market } = useCatalog().config.contracts;
  const all = useLines(s.checkout ?? []);
  const lines = all.lines.filter((l) => l.it.price != null);
  const real = lines.filter((l) => isReal(l, market));
  const demo = lines.filter((l) => !isReal(l, market));
  // Real editions are priced per unit; a demo lot is one price for the lot.
  const units = (l: Line) => (isReal(l, market) ? Math.min(amounts[l.it.key] ?? 1, l.it.listing!.amount) : 1);
  const subtotal = lines.reduce((a, l) => a + l.it.price! * units(l), 0);
  const needsKyc = lines.some((l) => l.c.category === "estate") && !s.verified;
  const royalties = lines.reduce((a, l) => a + l.it.price! * units(l) * (l.c.royalty / 100), 0);
  const short = real.length > 0 && (s.wallet?.balance ?? 0) < real.reduce((a, l) => a + l.it.price! * units(l), 0);

  useEffect(() => {
    if (!s.checkout) return;
    setPhase("review");
    setAmounts({});
    setOp(null);
  }, [s.checkout]);

  const confirm = async () => {
    setPhase("busy");
    if (real.length) {
      const hash = await tx.run(
        real.length > 1 ? `${real.length} items bought` : `${real[0].it.name} bought`,
        buy(market!, real.map((l) => ({ listingId: l.it.listing!.id, amount: units(l), price: l.it.price! }))),
      );
      if (!hash) return setPhase("review");
      setOp(hash);
      real.forEach((l) => s.removeFromCart(l.it.key));
    } else {
      await new Promise((r) => setTimeout(r, 700));
    }
    setBought(lines);
    if (demo.length) s.completePurchase(demo.map((l) => l.it.key));
    setPhase("done");
  };

  const close = () => phase !== "busy" && s.closeCheckout();

  return (
    <Modal open={!!s.checkout} onClose={close} title={phase === "done" ? (op ? (bought.length > 1 ? "You own them" : "You own it") : "Demo purchase saved") : lines.length > 1 ? `Buy ${lines.length} items` : "Complete purchase"}>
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
            {op ? (
              <>
                The payment, royalty and transfer settled in one operation.{" "}
                <a href={explorerUrl(op)} target="_blank" rel="noopener noreferrer" className="text-brand underline underline-offset-2">
                  See it on the explorer
                </a>
              </>
            ) : (
              <>{bought.length > 1 ? "These items are" : "This item is"} sample data, so nothing was sent to Tezos and no tez moved. Your profile shows the result in this browser.</>
            )}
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
                {isReal({ c, it }, market) && it.listing!.amount > 1 && (
                  <label className="text-[12px] text-dim flex items-center gap-1.5">
                    Units
                    <input
                      type="number"
                      min={1}
                      max={it.listing!.amount}
                      value={units({ c, it })}
                      disabled={phase !== "review"}
                      onChange={(e) => setAmounts((x) => ({ ...x, [it.key]: Math.max(1, Math.min(it.listing!.amount, Math.floor(+e.target.value) || 1)) }))}
                      className="input h-8 w-16 px-2 num"
                      aria-label={`Units of ${it.name}`}
                    />
                  </label>
                )}
                <Tez v={it.price! * units({ c, it })} className="text-sm font-semibold" />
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
              {demo.length > 0 && (
                <p className="mt-4 rounded-xl bg-card-2 p-3 text-[13px] text-muted">
                  {real.length
                    ? `${demo.length} of these ${demo.length === 1 ? "is a demo listing" : "are demo listings"}: buying ${demo.length === 1 ? "it" : "them"} is simulated and not part of the amount your wallet signs.`
                    : "Demo listing: the purchase is simulated in this browser and your wallet is not asked to sign."}
                </p>
              )}
              <button className="btn btn-primary w-full h-12 mt-4 text-[15px]" disabled={phase !== "review" || lines.length === 0 || short} onClick={confirm}>
                {phase === "busy" || all.loading ? (
                  <>
                    <Loader2 className="w-4 h-4 spin" /> {tx.label}
                  </>
                ) : lines.length === 0 ? (
                  "No longer for sale"
                ) : short ? (
                  "Not enough tez in this wallet"
                ) : real.length ? (
                  "Confirm purchase"
                ) : (
                  "Confirm demo purchase"
                )}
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
            {t.op && (
              <a href={explorerUrl(t.op)} target="_blank" rel="noopener noreferrer" className="text-[13px] text-brand underline underline-offset-2">
                See the operation
              </a>
            )}
          </div>
          <button onClick={() => s.dismiss(t.id)} className="text-dim hover:text-fg" aria-label="Dismiss">
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
