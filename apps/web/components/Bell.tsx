"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Bell as BellIcon, Settings } from "lucide-react";
import { fmtAgo } from "@/lib/data";
import { api, type Inbox } from "@/lib/api";
import { useLive } from "@/lib/live";
import { useStore } from "@/lib/store";
import { invalidate, useApi } from "@/lib/use-api";

/** Notifications of the signed-in wallet. Also keeps the live stream open. */
export default function Bell() {
  useLive();
  const { wallet } = useStore();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { data } = useApi<Inbox>(wallet?.signedIn ? "/v1/me/notifications" : null, { every: 60_000 });
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) && setOpen(false);
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", away);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", away);
    };
  }, [open]);
  if (!wallet?.signedIn) return null;
  const unread = data?.unread ?? 0;
  const read = (ids?: number[]) => api.markRead(ids).then(() => invalidate("/v1/me/notifications")).catch(() => {});
  return (
    <div className="relative" ref={box}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} className="relative w-10 h-10 grid place-items-center rounded-full hover:bg-card-2 text-muted hover:text-fg">
        <BellIcon className="w-[18px] h-[18px]" />
        {unread > 0 && <span className="absolute top-1 right-1 min-w-4 h-4 px-1 rounded-full bg-brand text-brand-ink text-[10px] font-bold grid place-items-center">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="rise fixed inset-x-4 top-16 sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-96 panel shadow-2xl z-50">
          <div className="flex items-center justify-between px-4 h-12 border-b border-line">
            <span className="font-semibold">Notifications</span>
            <span className="flex items-center gap-3">
              {unread > 0 && <button className="text-[13px] text-brand" onClick={() => read()}>Mark all as read</button>}
              <Link href="/settings" onClick={() => setOpen(false)} aria-label="Notification settings" className="text-muted hover:text-fg"><Settings className="w-4 h-4" /></Link>
            </span>
          </div>
          <div className="max-h-[60vh] overflow-y-auto p-1.5">
            {!data?.notifications.length && <p className="text-sm text-muted text-center py-10 px-6">Nothing yet. Offers, sales, price alerts and rent show up here.</p>}
            {data?.notifications.map((n) => (
              <button
                key={n.id}
                className="w-full text-left flex gap-3 rounded-xl px-3 py-2.5 hover:bg-card-2"
                onClick={() => {
                  setOpen(false);
                  if (!n.read) void read([n.id]);
                  router.push(n.href);
                }}
              >
                <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${n.read ? "" : "bg-brand"}`} />
                <span className="min-w-0">
                  <span className={`block text-sm ${n.read ? "text-muted" : "font-medium"}`}>{n.title}</span>
                  <span className="block text-[12px] text-dim">{n.body} {fmtAgo(Math.max(0, Math.floor((Date.now() - new Date(n.at).getTime()) / 60_000)))}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
