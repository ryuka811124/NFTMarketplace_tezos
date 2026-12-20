"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Bell, Mail, MonitorSmartphone, Send, Trash2 } from "lucide-react";
import { ProfilePicture } from "@/components/ProfilePicture";
import { MyCases, VerifyButton } from "@/components/Trust";
import { Empty, Tez, Verified } from "@/components/ui";
import { api, type Alert, type Channels, type Me } from "@/lib/api";
import { useCatalog } from "@/lib/catalog";
import { pushIsOn, pushOff, pushOn, pushSupported } from "@/lib/push";
import { useStore } from "@/lib/store";
import { invalidate, useApi } from "@/lib/use-api";

const TOPIC: Record<string, string> = {
  offers: "Offers on your items, and being outbid",
  sales: "Sales, purchases and items sent to you",
  alerts: "Price alerts",
  drops: "Drop reminders",
  rent: "Rent that is ready to collect",
  likes: "Items you like going on sale",
  account: "Your account, applications and reports",
};

export default function SettingsPage() {
  return (
    <Suspense>
      <Settings />
    </Suspense>
  );
}

function useSay() {
  const { toast } = useStore();
  return async (job: () => Promise<unknown>, done?: string) => {
    try {
      await job();
      if (done) toast({ title: done, tone: "ok" });
      return true;
    } catch (err) {
      toast({ title: "Not saved", body: err instanceof Error ? err.message : undefined, tone: "warn" });
      return false;
    }
  };
}

function Settings() {
  const store = useStore();
  const params = useSearchParams();
  const router = useRouter();
  const say = useSay();
  // Links from our emails land here, perhaps on a device with no wallet.
  useEffect(() => {
    const [code, token, address] = [params.get("verify"), params.get("unsubscribe"), params.get("address")];
    if (!code && !token) return;
    router.replace("/settings");
    if (code) void say(() => api.emailVerify(code), "Email confirmed");
    else if (token && address) void say(() => api.unsubscribe(address, token), "You will get no more emails");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!store.hydrated) return <div className="min-h-[60vh]" />;
  return (
    <div className="mx-auto max-w-3xl px-4 sm:px-6 pt-10">
      <h1 className="display text-4xl sm:text-5xl font-bold">Settings</h1>
      {store.wallet?.signedIn ? (
        <div className="mt-8 space-y-6">
          <ProfileForm />
          <Notifications />
          <Alerts />
          <Trust />
          <p className="text-sm text-muted">
            Building on Terrastra? API keys and webhooks are on the <Link href="/developers" className="text-brand">developers page</Link>.
          </p>
        </div>
      ) : (
        <div className="mt-8">
          <Empty title="Sign in to change your settings" body="Your wallet signs a message. It costs nothing and sends nothing." action={<button className="btn btn-primary" onClick={() => store.requireSignIn(() => {})}>Sign in</button>} />
        </div>
      )}
    </div>
  );
}

function Trust() {
  const { data } = useApi<Me>("/v1/me");
  const { verified, setKycOpen } = useStore();
  if (!data) return null;
  return (
    <section className="panel p-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h2 className="font-semibold text-lg">Badge, requests and reports</h2>
          <p className="text-sm text-muted">A badge shows that our team checked who you are.</p>
        </div>
        {data.profile.verified ? <span className="inline-flex items-center gap-1.5 text-sm"><Verified /> Verified</span> : <VerifyButton name="your account" button />}
      </div>
      <div className="mt-4 pt-4 border-t border-line flex items-center justify-between gap-4 flex-wrap">
        <div>
          <div className="font-medium">Investor check</div>
          <p className="text-sm text-muted">{verified ? "Your address can hold property units." : "Needed only to hold property units."}</p>
        </div>
        <button className="btn btn-soft" onClick={() => setKycOpen(true)}>{verified ? "See details" : "Check my status"}</button>
      </div>
      <MyCases />
      {data.admin && <Link href="/admin" className="btn btn-soft mt-5">Open the admin page</Link>}
    </section>
  );
}

function ProfileForm() {
  const { data } = useApi<Me>("/v1/me");
  const say = useSay();
  const [form, setForm] = useState<{ displayName: string; bio: string; website: string; x: string; instagram: string; shows: string; avatarUrl: string | null } | null>(null);
  const p = data?.profile;
  useEffect(() => {
    if (p) setForm((f) => f ?? { displayName: p.displayName ?? "", bio: p.bio ?? "", website: p.links.website ?? "", x: p.links.x ?? "", instagram: p.links.instagram ?? "", shows: p.exhibitions.map((e) => [e.title, e.place, e.year, e.url].filter(Boolean).join(" | ")).join("\n"), avatarUrl: p.avatarUrl });
  }, [p]);
  if (!form || !p) return <div className="panel h-72 animate-pulse" />;
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const save = () =>
    say(async () => {
      const clean = (s: string) => s.trim() || undefined;
      const exhibitions = form.shows.split("\n").filter((l) => l.trim()).map((l) => {
        const [title, place, year, url] = l.split("|").map((x) => x.trim());
        if (!title || !place || !/^\d{4}$/.test(year ?? "")) throw new Error(`Write each exhibition as Title | Place | Year. This one is not: ${l.trim()}`);
        return { title, place, year: Number(year), ...(url ? { url } : {}) };
      });
      await api.saveProfile({
        exhibitions,
        displayName: form.displayName.trim() || null,
        bio: form.bio.trim() || null,
        avatarUrl: form.avatarUrl,
        links: { website: clean(form.website), x: clean(form.x)?.replace(/^@/, ""), instagram: clean(form.instagram)?.replace(/^@/, "") },
      });
      invalidate("/v1/me");
      invalidate("/v1/profiles");
    }, "Profile saved");
  return (
    <section className="panel p-6">
      <h2 className="font-semibold text-lg">Profile</h2>
      <p className="text-sm text-muted">Public, next to your address.</p>
      <div className="mt-5 flex items-center gap-4">
        <ProfilePicture address={p.address} url={form.avatarUrl} size={72} />
        <label className="btn btn-ghost cursor-pointer">
          Choose a picture
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void say(async () => setForm({ ...form, avatarUrl: (await api.upload(f)).uri }));
            }}
          />
        </label>
        {form.avatarUrl && <button className="text-[13px] text-rose" onClick={() => setForm({ ...form, avatarUrl: null })}>Remove</button>}
      </div>
      <div className="mt-5 grid sm:grid-cols-2 gap-4">
        <Field label="Name"><input className="input" maxLength={40} value={form.displayName} onChange={set("displayName")} /></Field>
        <Field label="Website"><input className="input" type="url" placeholder="https://" value={form.website} onChange={set("website")} /></Field>
        <Field label="X"><input className="input" maxLength={40} placeholder="@name" value={form.x} onChange={set("x")} /></Field>
        <Field label="Instagram"><input className="input" maxLength={40} placeholder="@name" value={form.instagram} onChange={set("instagram")} /></Field>
      </div>
      <div className="mt-4"><Field label="About you"><textarea className="input h-24 py-2.5 resize-none" maxLength={280} value={form.bio} onChange={set("bio")} /></Field></div>
      <div className="mt-4"><Field label="Exhibitions, for artists"><textarea className="input h-24 py-2.5" placeholder={"Title | Gallery, City | 2026 | https://link (optional)"} value={form.shows} onChange={set("shows")} /></Field></div>
      <button className="btn btn-primary mt-5" onClick={save}>Save profile</button>
    </section>
  );
}

function Notifications() {
  const { data: ch, refresh } = useApi<Channels>("/v1/me/channels");
  const say = useSay();
  const [email, setEmail] = useState("");
  const [here, setHere] = useState(false);
  useEffect(() => void pushIsOn().then(setHere, () => {}), []);
  if (!ch) return <div className="panel h-72 animate-pulse" />;
  const act = async (job: () => Promise<unknown>, done?: string) => {
    await say(job, done);
    refresh();
  };
  const { available } = ch;
  return (
    <section className="panel p-6">
      <h2 className="font-semibold text-lg">Notifications</h2>
      <p className="text-sm text-muted">Everything shows up under the bell. Choose where else to get it.</p>

      <div className="mt-4 divide-y divide-line">
        <Row icon={<Mail className="w-4 h-4" />} title="Email" note={ch.email ?? (ch.emailPending ? `Open the link we sent to ${ch.emailPending}` : available.email ? "Not connected" : "Not set up on this site yet")}>
          {ch.email ? (
            <button className="btn btn-ghost h-9" onClick={() => act(api.emailRemove, "Email removed")}>Remove</button>
          ) : (
            available.email && (
              <form className="flex gap-2 w-full sm:w-auto" onSubmit={(e) => { e.preventDefault(); void act(() => api.emailSet(email), "Check your inbox"); }}>
                <input className="input h-9" type="email" required placeholder="you@example.com" aria-label="Email address" value={email} onChange={(e) => setEmail(e.target.value)} />
                <button className="btn btn-soft h-9">Connect</button>
              </form>
            )
          )}
        </Row>
        <Row icon={<Send className="w-4 h-4" />} title="Telegram" note={ch.telegram ? "Connected" : available.telegram ? "Opens a chat with our bot" : "Not set up on this site yet"}>
          {ch.telegram ? (
            <button className="btn btn-ghost h-9" onClick={() => act(api.telegramRemove, "Telegram removed")}>Remove</button>
          ) : (
            available.telegram && (
              <button className="btn btn-soft h-9" onClick={() => {
                const tab = window.open("", "_blank"); // before waiting, or the browser blocks it
                void act(async () => {
                  const { url } = await api.telegramLink();
                  if (tab) tab.location.href = url;
                  else window.location.href = url;
                });
              }}>Connect</button>
            )
          )}
        </Row>
        <Row icon={<MonitorSmartphone className="w-4 h-4" />} title="This browser" note={!available.push ? "Not set up on this site yet" : !pushSupported() ? "This browser cannot show them" : here ? "On" : "Off"}>
          {available.push && pushSupported() && (
            <button
              className={`btn h-9 ${here ? "btn-ghost" : "btn-soft"}`}
              onClick={() => act(async () => {
                if (here) await pushOff();
                else await pushOn(available.push!);
                setHere(!here);
              })}
            >
              {here ? "Turn off" : "Turn on"}
            </button>
          )}
        </Row>
      </div>

      <div className="label mt-6 mb-2">Also send me</div>
      <div className="space-y-2">
        {ch.topics.map((t) => (
          <label key={t} className="flex items-center gap-3 text-sm cursor-pointer">
            <input
              type="checkbox"
              className="accent-[var(--brand)]"
              checked={!ch.muted.includes(t)}
              onChange={(e) => act(() => api.mute(e.target.checked ? ch.muted.filter((m) => m !== t) : [...ch.muted, t]))}
            />
            {TOPIC[t] ?? t}
          </label>
        ))}
      </div>
    </section>
  );
}

function Alerts() {
  const { data, refresh } = useApi<{ alerts: Alert[] }>("/v1/me/alerts");
  const { bySlug } = useCatalog();
  const say = useSay();
  const text = (a: Alert) => {
    const name = bySlug.get(a.slug)?.name ?? a.slug;
    if (a.kind === "drop") return <>Drop reminder: {a.slug.replace(/-/g, " ")}</>;
    return <>{a.kind === "price_below" ? `${name} #${a.tokenId}` : `Floor of ${name}`} {a.kind === "floor_above" ? "rises to" : "falls to"} <Tez v={a.price} compact={false} /></>;
  };
  return (
    <section className="panel p-6">
      <h2 className="font-semibold text-lg">Alerts</h2>
      {!data?.alerts.length ? (
        <p className="text-sm text-muted mt-1">None yet. Set one with the <Bell className="inline w-3.5 h-3.5" /> button on a collection or an item.</p>
      ) : (
        <ul className="mt-3 divide-y divide-line">
          {data.alerts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 py-3 text-sm">
              <span className="flex-1">{text(a)}</span>
              <span className="text-[12px] text-dim">{a.active ? "waiting" : `sent ${a.firedAt ? new Date(a.firedAt).toLocaleDateString() : ""}`}</span>
              {!a.active && a.kind !== "drop" && (
                <button className="text-brand text-[13px]" onClick={() => say(() => api.alertAdd({ kind: a.kind, slug: a.slug, tokenId: a.tokenId ?? undefined, price: a.price! })).then(refresh)}>Set again</button>
              )}
              <button aria-label="Delete alert" className="text-dim hover:text-rose" onClick={() => say(() => api.alertRemove(a.id)).then(refresh)}><Trash2 className="w-4 h-4" /></button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="block">
    <span className="label block mb-2">{label}</span>
    {children}
  </label>
);

const Row = ({ icon, title, note, children }: { icon: React.ReactNode; title: string; note: string; children?: React.ReactNode }) => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-3 py-4">
    <span className="w-9 h-9 rounded-full bg-card-2 grid place-items-center text-muted">{icon}</span>
    <span className="flex-1 min-w-40">
      <span className="block font-medium text-sm">{title}</span>
      <span className="block text-[13px] text-muted">{note}</span>
    </span>
    {children}
  </div>
);
