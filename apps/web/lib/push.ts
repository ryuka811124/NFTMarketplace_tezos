// Browser notifications through the Push API and public/sw.js.

import { api } from "./api";

export const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const bytes = (b64url: string) => Uint8Array.from(atob(b64url.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function pushOn(publicKey: string) {
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this site in your browser's settings.");
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) });
  await api.pushAdd(sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } });
}

const current = async () => (pushSupported() ? ((await (await navigator.serviceWorker.getRegistration("/sw.js"))?.pushManager.getSubscription()) ?? null) : null);
export const pushIsOn = async () => !!(await current());

export async function pushOff() {
  const sub = await current();
  if (!sub) return;
  await api.pushRemove(sub.endpoint);
  await sub.unsubscribe();
}
