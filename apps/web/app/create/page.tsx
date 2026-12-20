"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Building2, Check, CheckCircle2, Dices, Gamepad2, ImagePlus, Loader2, Palette, Plus, ShieldCheck, Trash2 } from "lucide-react";
import Artwork from "@/components/Artwork";
import { Tez } from "@/components/ui";
import { api, type Upload } from "@/lib/api";
import { createToken } from "@/lib/calls";
import { useCatalog } from "@/lib/catalog";
import { shortAddr, type ArtStyle } from "@/lib/data";
import { useStore } from "@/lib/store";
import { useTx } from "@/lib/use-tx";

type Kind = "art" | "game" | "estate";
const KINDS: { id: Kind; icon: React.ElementType; title: string; body: string; color: string }[] = [
  { id: "art", icon: Palette, title: "Artwork", body: "A 1/1 or an edition with TZIP-21 provenance and enforced royalties.", color: "var(--brand)" },
  { id: "game", icon: Gamepad2, title: "Game asset", body: "Skins, boards, passes and other items that Liquen Arena reads from the holder's wallet.", color: "var(--violet)" },
  { id: "estate", icon: Building2, title: "Property interest", body: "Tokenize a property through its SPV with transfer rules that require KYC. Issuers are onboarded with TERRACITY.", color: "var(--sand)" },
];
const STEPS = ["Type", "Media", "Details", "Review"];
const STYLE_FOR: Record<Kind, ArtStyle[]> = { art: ["strata", "bauhaus", "solar", "flow"], game: ["dice", "board", "chess", "pass"], estate: ["house", "tower", "lofts", "mixed"] };
const PALETTES = [
  ["#0E1B2C", "#FF6B3D", "#F4C98B", "#3FD9A0", "#9C8CFF", "#F3F0EA"],
  ["#F2E6D3", "#E0442E", "#1E4FA8", "#F2B632", "#151515"],
  ["#16131F", "#9C8CFF", "#FF6B3D", "#3FD9A0", "#F3F0EA"],
  ["#F4C98B", "#E07A4F", "#2C3A4A", "#9CC5C9", "#F7EFE3"],
];

export default function CreatePage() {
  return (
    <Suspense>
      <Create />
    </Suspense>
  );
}

function Create() {
  const params = useSearchParams();
  const store = useStore();
  const [step, setStep] = useState(0);
  const [kind, setKind] = useState<Kind>("art");
  const [file, setFile] = useState<string | null>(null);
  const [seed, setSeed] = useState(4242);
  const [styleIdx, setStyleIdx] = useState(0);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [editions, setEditions] = useState(1);
  const [royalty, setRoyalty] = useState(7.5);
  const [traits, setTraits] = useState<{ type: string; value: string }[]>([{ type: "", value: "" }]);
  const [game, setGame] = useState("Backgammon");
  const [estate, setEstate] = useState({ address: "", valuation: "", units: "", yieldPct: "", spv: "" });
  const [phase, setPhase] = useState<"idle" | "busy" | "done">("idle");
  const [working, setWorking] = useState("");
  const [minted, setMinted] = useState(false);
  const [mintNow, setMintNow] = useState<number | null>(null); // null: all of them
  const [mine, setMine] = useState(false);
  const [similar, setSimilar] = useState<Upload["similar"]>([]);
  const picked = useRef<File | null>(null);
  const previewBox = useRef<HTMLDivElement>(null);
  const tx = useTx();
  const { config } = useCatalog();
  const studio = kind === "game" ? config.contracts.gameStudio : config.contracts.studio;
  // Without a studio contract and IPFS there is nothing to mint with: keep a draft.
  const real = kind !== "estate" && !!studio && config.media.minting;

  useEffect(() => {
    const t = params.get("type");
    if (t === "estate" || t === "game") {
      setKind(t);
      setRoyalty(t === "estate" ? 0.5 : 5);
    }
  }, [params]);

  const style = STYLE_FOR[kind][styleIdx % 4];
  const palette = PALETTES[(styleIdx + (kind === "game" ? 2 : kind === "estate" ? 3 : 0)) % PALETTES.length];
  const preview = file ? <img src={file} alt="Upload preview" className="w-full h-full object-cover" /> : <Artwork style={style} seed={seed} palette={palette} className="w-full h-full" />;
  const storageBurn = 0.06 + editions * 0.0004 + traits.filter((t) => t.type).length * 0.002;
  const canNext = step === 0 || (step === 1) || (step === 2 && name.trim().length > 1 && (kind !== "estate" || (estate.address.trim().length > 1 && estate.spv.trim().length > 1 && +estate.valuation >= 10_000 && +estate.units > 0)));

  const choose = (f: File | null | undefined) => {
    if (!f) return;
    if (f.size > config.media.maxMb * 1024 * 1024) return store.toast({ title: "File too large", body: `The limit is ${config.media.maxMb} MB.`, tone: "warn" });
    if (file) URL.revokeObjectURL(file);
    picked.current = f;
    setSimilar([]);
    setFile(URL.createObjectURL(f));
  };
  const clearFile = () => {
    if (file) URL.revokeObjectURL(file);
    picked.current = null;
    setSimilar([]);
    setFile(null);
  };

  /** The chosen file, or the generated artwork as a stand-alone SVG. */
  const artwork = (): Blob => {
    if (picked.current) return picked.current;
    const svg = previewBox.current!.querySelector("svg")!.cloneNode(true) as SVGElement;
    svg.removeAttribute("class");
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    svg.setAttribute("width", "1600");
    svg.setAttribute("height", "1600");
    return new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
  };

  const mint = async () => {
    if (kind === "estate") return apply();
    if (!real) return saveDraft();
    setPhase("busy");
    try {
      if (!store.wallet!.signedIn) {
        setWorking("Sign in with your wallet…");
        if (!(await store.signIn())) return setPhase("idle");
      }
      setWorking("Uploading the picture…");
      const up = await api.upload(artwork());
      if (up.similar.length && !similar.length) {
        // Stop once and say so. Pressing Mint again goes on.
        setSimilar(up.similar);
        return setPhase("idle");
      }
      setWorking("Storing it on IPFS…");
      const { uri } = await api.metadata({
        cid: up.cid,
        name: name.trim(),
        description: desc.trim(),
        attributes: traits.filter((t) => t.type.trim() && t.value.trim()).map((t) => ({ name: t.type.trim(), value: t.value.trim() })),
        editions,
        royaltyBps: Math.round(royalty * 100),
        game: kind === "game" ? game : undefined,
      });
      setWorking("");
      const me = store.wallet!.address;
      const ok = await tx.run(`${name.trim()} minted`, createToken(studio!, { creator: me, metadataUri: uri, supply: editions, mintNow: mintNow ?? editions, royaltyBps: Math.round(royalty * 100) }));
      if (!ok) return setPhase("idle");
      setMinted(true);
      setPhase("done");
    } catch (err) {
      store.toast({ title: "Not minted", body: err instanceof Error ? err.message : "Something went wrong.", tone: "warn" });
      setPhase("idle");
    }
  };

  // Connecting a wallet first delays the call; it must then see the wallet.
  const latestMint = useRef(mint);
  latestMint.current = mint;

  const apply = async () => {
    setPhase("busy");
    try {
      if (!store.wallet!.signedIn && !(await store.signIn())) return setPhase("idle");
      await api.apply({ name: name.trim(), description: desc.trim(), address: estate.address.trim(), spv: estate.spv.trim(), valuationUsd: +estate.valuation, units: +estate.units, yieldPct: +estate.yieldPct || 0 });
      setPhase("done");
    } catch (err) {
      store.toast({ title: "Not sent", body: err instanceof Error ? err.message : undefined, tone: "warn" });
      setPhase("idle");
    }
  };

  const saveDraft = () => {
    setPhase("busy");
    setTimeout(() => {
      setPhase("done");
      store.addMinted({ name, seed, kind });
      store.toast({ title: "Draft saved in this browser", body: name, tone: "ok" });
    }, 400);
  };

  return (
    <div className="mx-auto max-w-[1180px] px-4 sm:px-6 pt-10">
      <div className="label mb-2">Studio</div>
      <h1 className="display text-4xl sm:text-5xl font-bold">Create on Terrastra</h1>

      {/* stepper */}
      <ol className="mt-8 grid grid-cols-4 gap-2">
        {STEPS.map((s, i) => (
          <li key={s}>
            <div className={`h-1 rounded-full ${i <= step ? "bg-brand" : "bg-card-2"}`} />
            <div className={`mt-2 text-[13px] ${i === step ? "text-fg font-medium" : "text-dim"}`}>
              <span className="num mr-1.5">{String(i + 1).padStart(2, "0")}</span>
              {s}
            </div>
          </li>
        ))}
      </ol>

      <div className="mt-8 grid lg:grid-cols-[1fr_380px] gap-8">
        <div className="min-w-0">
          {step === 0 && (
            <div className="grid gap-3">
              {KINDS.map((k) => (
                <button
                  key={k.id}
                  onClick={() => {
                    setKind(k.id);
                    setRoyalty(k.id === "estate" ? 0.5 : k.id === "game" ? 5 : 7.5);
                  }}
                  className={`panel p-5 flex items-start gap-4 text-left transition ${kind === k.id ? "border-brand ring-1 ring-brand" : "hover:border-line-2"}`}
                >
                  <span className="w-12 h-12 rounded-2xl grid place-items-center shrink-0" style={{ background: `color-mix(in oklab, ${k.color} 16%, transparent)`, color: k.color }}>
                    <k.icon className="w-5 h-5" />
                  </span>
                  <span className="flex-1">
                    <span className="block font-semibold text-lg">{k.title}</span>
                    <span className="block text-sm text-muted mt-0.5">{k.body}</span>
                  </span>
                  <span className={`w-5 h-5 rounded-full border-2 grid place-items-center mt-1 ${kind === k.id ? "border-brand bg-brand text-brand-ink" : "border-line-2"}`}>
                    {kind === k.id && <Check className="w-3 h-3" />}
                  </span>
                </button>
              ))}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <label
                className="panel border-dashed border-2 grid place-items-center text-center p-10 cursor-pointer hover:border-brand transition-colors"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  choose(e.dataTransfer.files[0]);
                }}
              >
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
                  className="hidden"
                  onChange={(e) => choose(e.target.files?.[0])}
                />
                <ImagePlus className="w-8 h-8 text-dim" />
                <div className="font-semibold mt-3">Drop an image here or browse</div>
                <div className="text-[13px] text-dim mt-1">PNG, JPG, GIF, SVG or WEBP · up to {config.media.maxMb} MB · stored on IPFS when you mint</div>
              </label>
              <div className="panel p-5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-semibold">No file? Generate an artwork</div>
                    <div className="text-[13px] text-muted">Shuffle until you like it. The artwork you see is what gets minted.</div>
                  </div>
                  <button
                    className="btn btn-ghost"
                    onClick={() => {
                      clearFile();
                      setSeed(Math.floor(Math.random() * 1e9));
                      setStyleIdx((s) => s + 1);
                    }}
                  >
                    <Dices className="w-4 h-4" /> Shuffle
                  </button>
                </div>
                {file && (
                  <button className="mt-3 text-[13px] text-rose inline-flex items-center gap-1" onClick={clearFile}>
                    <Trash2 className="w-3.5 h-3.5" /> Remove upload
                  </button>
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <Field label="Name">
                <input className="input h-11" value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "estate" ? "e.g. Riverside Commons" : kind === "game" ? "e.g. Obsidian Dice" : "e.g. Strata #001"} />
              </Field>
              <Field label="Description">
                <textarea className="input h-28 py-2.5 resize-none" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Tell collectors what makes this special." />
              </Field>
              {kind === "estate" ? (
                <div className="panel p-5 space-y-4" style={{ borderColor: "color-mix(in oklab, var(--sand) 35%, transparent)" }}>
                  <div className="flex items-center gap-2 text-sand text-sm font-semibold">
                    <Building2 className="w-4 h-4" /> Property and SPV
                  </div>
                  <div className="grid sm:grid-cols-2 gap-4">
                    <Field label="Property address"><input className="input" value={estate.address} onChange={(e) => setEstate({ ...estate, address: e.target.value })} placeholder="City, State" /></Field>
                    <Field label="SPV legal name"><input className="input" value={estate.spv} onChange={(e) => setEstate({ ...estate, spv: e.target.value })} placeholder="… SPV LLC (DE)" /></Field>
                    <Field label="Valuation (USD)"><input className="input num" inputMode="numeric" value={estate.valuation} onChange={(e) => setEstate({ ...estate, valuation: e.target.value.replace(/\D/g, "") })} placeholder="4200000" /></Field>
                    <Field label="Units to issue"><input className="input num" inputMode="numeric" value={estate.units} onChange={(e) => setEstate({ ...estate, units: e.target.value.replace(/\D/g, "") })} placeholder="420000" /></Field>
                    <Field label="Target yield (%)"><input className="input num" inputMode="decimal" value={estate.yieldPct} onChange={(e) => setEstate({ ...estate, yieldPct: e.target.value.replace(/[^\d.]/g, "") })} placeholder="6.1" /></Field>
                    <Field label="Unit price">
                      <div className="input grid items-center num text-muted">{estate.valuation && estate.units ? `$${(+estate.valuation / +estate.units).toFixed(2)}` : "—"}</div>
                    </Field>
                  </div>
                  <div className="rounded-xl bg-card-2 p-3 text-[13px] text-muted flex gap-2">
                    <ShieldCheck className="w-4 h-4 shrink-0 mt-px text-mint" /> Before trading opens, the issuer completes onboarding and submits the documents (operating agreement, appraisal and title). A transfer allowlist is attached to the token automatically.
                  </div>
                </div>
              ) : (
                <>
                  <div className="grid sm:grid-cols-2 gap-4">
                    <Field label="Editions">
                      <input className="input num" type="number" min={1} max={10000} value={editions} onChange={(e) => {
                        setEditions(Math.max(1, Math.min(10000, Math.floor(+e.target.value) || 1)));
                        setMintNow(null);
                      }} />
                    </Field>
                    {editions > 1 && (
                      <Field label="Minted to you now">
                        <input className="input num" type="number" min={0} max={editions} value={mintNow ?? editions} onChange={(e) => setMintNow(Math.max(0, Math.min(editions, Math.floor(+e.target.value) || 0)))} />
                      </Field>
                    )}
                    {kind === "game" && (
                      <Field label="Usable in">
                        <select className="input" value={game} onChange={(e) => setGame(e.target.value)}>
                          <option>Backgammon</option>
                          <option>Chess</option>
                          <option>All Arena games</option>
                        </select>
                      </Field>
                    )}
                  </div>
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="label">Traits</span>
                      <button className="text-[13px] text-brand inline-flex items-center gap-1" onClick={() => setTraits([...traits, { type: "", value: "" }])}>
                        <Plus className="w-3.5 h-3.5" /> Add trait
                      </button>
                    </div>
                    <div className="mt-2 space-y-2">
                      {traits.map((t, i) => (
                        <div key={i} className="flex gap-2">
                          <input className="input" placeholder="Type (e.g. Material)" value={t.type} onChange={(e) => setTraits(traits.map((x, k) => (k === i ? { ...x, type: e.target.value } : x)))} />
                          <input className="input" placeholder="Value (e.g. Jade)" value={t.value} onChange={(e) => setTraits(traits.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))} />
                          <button className="w-10 shrink-0 grid place-items-center text-dim hover:text-rose" onClick={() => setTraits(traits.filter((_, k) => k !== i))} aria-label="Remove trait">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
              <Field label={`Creator earnings · ${royalty}%`}>
                <input type="range" min={0} max={15} step={0.5} value={royalty} onChange={(e) => setRoyalty(+e.target.value)} className="w-full accent-[var(--brand)]" />
                <div className="text-[12px] text-dim mt-1">Paid to you on every secondary sale. The marketplace enforces it on Terrastra.</div>
              </Field>
            </div>
          )}

          {step === 3 && (
            <div className="panel p-6">
              {phase === "done" ? (
                <div className="text-center py-6">
                  <CheckCircle2 className="w-12 h-12 text-mint mx-auto" />
                  <div className="display text-3xl font-bold mt-4">{kind === "estate" ? "Application sent" : minted ? "Minted" : "Draft saved"}</div>
                  <p className="text-muted mt-2">{kind === "estate" ? `Our team will look at ${name} and contact you. You get a notification when there is an answer.` : minted ? `${name} is on Tezos, and its picture and metadata are on IPFS.` : `${name} is a draft in this browser. It has not been sent to Tezos.`}</p>
                  <div className="mt-6 flex justify-center gap-2">
                    {kind === "estate" ? <Link href="/settings" className="btn btn-primary">See its status</Link> : <Link href="/profile" className="btn btn-primary">View in profile</Link>}
                    <button
                      className="btn btn-ghost"
                      onClick={() => {
                        setPhase("idle");
                        setStep(0);
                        setName("");
                        setDesc("");
                        setMinted(false);
                        setMine(false);
                        setMintNow(null);
                        setEditions(1);
                        clearFile();
                      }}
                    >
                      Create another
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="display text-2xl font-semibold">Review</div>
                  <div className="mt-5 space-y-2.5 text-sm">
                    {[
                      ["Type", KINDS.find((k) => k.id === kind)!.title],
                      ["Name", name],
                      kind === "estate" ? ["Units", Number(estate.units || 0).toLocaleString()] : ["Editions", String(editions)],
                      ["Creator earnings", `${royalty}%`],
                      ...(kind !== "estate" && editions > 1 ? [["Minted to you now", String(mintNow ?? editions)]] : []),
                      ...(kind === "estate" ? [["Address", estate.address], ["SPV", estate.spv], ["Valuation", `$${(+estate.valuation).toLocaleString("en-US")}`]] : [["Storage", real ? "Picture and TZIP-21 metadata on IPFS" : "Draft, in this browser"]]),
                    ].map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-4">
                        <span className="text-muted">{k}</span>
                        <span className="text-right truncate">{v}</span>
                      </div>
                    ))}
                    {kind !== "estate" && <>
                    <div className="h-px bg-line my-2" />
                    <div className="flex justify-between">
                      <span className="text-muted">Storage burn (est.)</span>
                      <Tez v={+storageBurn.toFixed(4)} compact={false} />
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted">Network fee (est.)</span>
                      <Tez v={0.0042} compact={false} />
                    </div>
                    </>}
                  </div>
                  {!real && kind !== "estate" && (
                    <p className="mt-5 rounded-xl bg-card-2 p-3 text-[13px] text-muted">Minting is not open on this site yet: {studio ? "IPFS storage is not set up" : "the studio contract is not deployed"}. You can keep a draft.</p>
                  )}
                  {kind === "estate" && <p className="mt-5 rounded-xl bg-card-2 p-3 text-[13px] text-muted">Nothing is minted now. Our team checks the SPV and the valuation first, and then sets up the property token with you.</p>}
                  {real && (
                    <label className="mt-5 flex items-start gap-2.5 text-[13px] text-muted cursor-pointer">
                      <input type="checkbox" className="mt-0.5 accent-[var(--brand)]" checked={mine} onChange={(e) => setMine(e.target.checked)} />
                      I made this work or have the right to publish it. Once minted, the picture is public and cannot be taken back.
                    </label>
                  )}
                  {similar.length > 0 && (
                    <p role="alert" className="mt-4 rounded-xl bg-card-2 p-3 text-[13px] text-rose">
                      A picture that looks the same was already uploaded by {similar.map((x) => shortAddr(x.uploader)).join(", ")}. Copies of other people&apos;s work are removed. If this is yours, mint again to continue.
                    </p>
                  )}
                  <button className="btn btn-primary w-full h-12 mt-6 text-[15px]" disabled={phase === "busy" || (real && !mine)} onClick={() => store.requireWallet(() => latestMint.current())}>
                    {phase === "busy" ? (
                      <>
                        <Loader2 className="w-4 h-4 spin" /> {tx.label ?? (working || (kind === "estate" ? "Sending…" : "Saving…"))}
                      </>
                    ) : kind === "estate" ? (
                      "Send application"
                    ) : real ? (
                      "Mint"
                    ) : (
                      "Save draft"
                    )}
                  </button>
                </>
              )}
            </div>
          )}

          {!(step === 3 && phase === "done") && (
            <div className="mt-6 flex justify-between">
              <button className="btn btn-ghost" disabled={step === 0 || phase === "busy"} onClick={() => setStep(step - 1)}>
                <ArrowLeft className="w-4 h-4" /> Back
              </button>
              {step < 3 && (
                <button className="btn btn-primary" disabled={!canNext} onClick={() => setStep(step + 1)}>
                  Continue <ArrowRight className="w-4 h-4" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* live preview */}
        <aside className="lg:sticky lg:top-24 self-start">
          <div className="label mb-3">Live preview</div>
          <div className="panel overflow-hidden">
            <div ref={previewBox} className="aspect-square bg-card-2">{preview}</div>
            <div className="p-4">
              <div className="text-[12px] text-muted">{store.wallet ? "Your collection" : "New collection"}</div>
              <div className="font-semibold text-lg truncate">{name || "Untitled"}</div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {kind === "estate" && estate.yieldPct && <span className="chip h-7 text-[12px]">{estate.yieldPct}% target yield</span>}
                {kind === "game" && <span className="chip h-7 text-[12px]"><Gamepad2 className="w-3 h-3" /> {game}</span>}
                {traits.filter((t) => t.type && t.value).map((t, i) => (
                  <span key={i} className="chip h-7 text-[12px]">
                    {t.type}: <span className="text-fg">{t.value}</span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="label block mb-2">{label}</span>
      {children}
    </label>
  );
}
