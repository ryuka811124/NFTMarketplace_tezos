// Sends queued messages out: email, Telegram, browser push and webhooks.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { and, eq, gt, sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import * as webpush from "web-push";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { contacts, indexerState, linkCodes, pushSubscriptions, webhooks } from "../db/schema";
import { GiveUp, type Handlers } from "../jobs";
import type { Secrets } from "../secret";
import type { Message } from "./notify";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const hashCode = (code: string) => createHash("sha256").update(code).digest("hex");

export const channelsReady = (c: Config) => ({
  email: !!c.SMTP_URL,
  telegram: c.TELEGRAM_BOT_TOKEN && c.TELEGRAM_BOT_NAME ? c.TELEGRAM_BOT_NAME : null,
  push: c.VAPID_PUBLIC_KEY && c.VAPID_PRIVATE_KEY ? c.VAPID_PUBLIC_KEY : null,
});

/* ------------------------------------------------------------------ Email */

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
}
export type SendMail = (mail: Mail) => Promise<void>;

export function openMail(config: Config): SendMail | null {
  if (!config.SMTP_URL) return null;
  const smtp = nodemailer.createTransport(config.SMTP_URL);
  return async (mail) => void (await smtp.sendMail({ from: config.MAIL_FROM, ...mail }));
}

export function messageMail(m: Message & { to: string }, config: Config, secrets: Secrets): Mail {
  const url = `${config.SITE_URL}${m.href}`;
  const token = secrets.sign("unsubscribe", m.address);
  const q = `address=${m.address}&token=${token}`;
  const stop = `${config.SITE_URL}/settings?unsubscribe=${token}&address=${m.address}`;
  return {
    to: m.to,
    subject: m.title,
    text: `${m.title}\n\n${m.body}\n\n${url}\n\nStop these emails: ${stop}`,
    html: `<div style="font:15px/1.5 system-ui,sans-serif;max-width:520px;margin:auto;padding:24px"><h1 style="font-size:20px">${escape(m.title)}</h1><p>${escape(m.body)}</p><p><a href="${escape(url)}" style="display:inline-block;background:#1d5cff;color:#fff;padding:10px 18px;border-radius:99px;text-decoration:none">Open Terrastra</a></p><p style="color:#777;font-size:12px"><a href="${escape(stop)}" style="color:#777">Stop these emails</a></p></div>`,
    headers: { "List-Unsubscribe": `<${config.API_PUBLIC_URL}/v1/email/unsubscribe?${q}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

/* --------------------------------------------------------------- Telegram */

async function telegram<T>(config: Config, method: string, body: object, timeoutMs = 15_000): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = (await res.json()) as { ok: boolean; result: T; description?: string };
  if (data.ok) return data.result;
  // 403: the person blocked the bot. 400: the chat is gone.
  if (res.status === 403 || res.status === 400) throw new GiveUp(data.description ?? "refused");
  throw new Error(data.description ?? `Telegram answered ${res.status}`);
}

interface Update {
  update_id: number;
  message?: { chat: { id: number; type: string }; text?: string };
}

/** What the bot is told: /start <code> joins this chat to a wallet, /stop ends it. */
export async function handleTelegram(db: Db, u: Update): Promise<{ chat: number; reply: string } | null> {
  const chat = u.message?.chat;
  const text = u.message?.text?.trim() ?? "";
  if (!chat || chat.type !== "private") return null;
  if (text === "/stop") {
    await db.update(contacts).set({ telegramChat: null }).where(eq(contacts.telegramChat, String(chat.id)));
    return { chat: chat.id, reply: "You will get no more messages here." };
  }
  const code = text.match(/^\/start (\w{16,64})$/)?.[1];
  if (!code) return { chat: chat.id, reply: "Open Terrastra, go to Settings, and choose Connect Telegram." };
  const [link] = await db
    .delete(linkCodes)
    .where(and(eq(linkCodes.codeHash, hashCode(code)), eq(linkCodes.kind, "telegram"), gt(linkCodes.expiresAt, new Date())))
    .returning();
  if (!link) return { chat: chat.id, reply: "This link has expired. Make a new one in Terrastra's settings." };
  await db.insert(contacts).values({ address: link.address, telegramChat: String(chat.id) }).onConflictDoUpdate({ target: contacts.address, set: { telegramChat: String(chat.id) } });
  return { chat: chat.id, reply: "Connected. Your Terrastra notifications arrive here from now on. Send /stop to end them." };
}

/** Ask Telegram for messages to the bot. Waits up to 25 seconds for one. */
export async function pollTelegram(db: Db, config: Config) {
  const name = "telegram";
  const [state] = await db.select().from(indexerState).where(eq(indexerState.name, name));
  const updates = await telegram<Update[]>(config, "getUpdates", { offset: (state?.level ?? -1) + 1, timeout: 25, allowed_updates: ["message"] }, 40_000);
  for (const u of updates) {
    const answer = await handleTelegram(db, u);
    if (answer) await telegram(config, "sendMessage", { chat_id: answer.chat, text: answer.reply }).catch(() => {});
    await db.insert(indexerState).values({ name, level: u.update_id }).onConflictDoUpdate({ target: indexerState.name, set: { level: u.update_id, updatedAt: new Date() } });
  }
}

/* --------------------------------------------------------------- Webhooks */

const PRIVATE = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) PRIVATE.addSubnet(net, bits, "ipv6");
/** Also true for IPv4 addresses written as IPv6 (::ffff:10.0.0.1). */
export function isPrivate(ip: string) {
  const mapped = ip.toLowerCase().match(/^::ffff:(.+)$/)?.[1];
  if (mapped) return isIP(mapped) === 4 ? PRIVATE.check(mapped, "ipv4") : true;
  return PRIVATE.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

/**
 * POST to an address somebody else chose. The address is checked at the moment
 * of connecting, so a name cannot be pointed at our own network in between,
 * and redirects are not followed.
 */
export function postOut(url: string, body: string, headers: Record<string, string>, allowPrivate = false): Promise<number> {
  const u = new URL(url);
  if (u.protocol !== "https:" && !(allowPrivate && u.protocol === "http:")) return Promise.reject(new GiveUp("webhooks must use https"));
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!allowPrivate && isIP(host) && isPrivate(host)) return Promise.reject(new GiveUp("private addresses are not allowed"));
  return new Promise((resolve, reject) => {
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(
      u,
      {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "user-agent": "Terrastra-Webhooks/1", ...headers },
        timeout: 10_000,
        lookup: (name, options, done) =>
          lookup(name, { ...options, all: true }, (err, list) => {
            if (err) return done(err, "", 4);
            if (!allowPrivate && list.some((x) => isPrivate(x.address))) return done(new Error("the address is on a private network"), "", 4);
            if (options.all) return (done as unknown as (e: null, l: typeof list) => void)(null, list);
            done(null, list[0].address, list[0].family);
          }),
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("timeout", () => req.destroy(new Error("no answer within 10 seconds")));
    req.on("error", reject);
    req.end(body);
  });
}

/** Header value: t=<unix seconds>,v1=<HMAC-SHA256 of "t.body" with the webhook's secret>. */
export function signWebhook(secret: string, body: string, at = Math.floor(Date.now() / 1000)) {
  return `t=${at},v1=${createHmac("sha256", secret).update(`${at}.${body}`).digest("hex")}`;
}
export const newWebhookSecret = () => `whsec_${randomBytes(24).toString("base64url")}`;

const MAX_FAILURES = 20;

async function sendWebhook(db: Db, config: Config, secrets: Secrets, p: { webhook: number; event: { id: string; type: string } }) {
  const [hook] = await db.select().from(webhooks).where(eq(webhooks.id, p.webhook));
  if (!hook || (!hook.active && p.event.type !== "ping")) return;
  const body = JSON.stringify(p.event);
  const secret = secrets.open("webhooks", Buffer.from(hook.secret, "base64")).toString();
  const note = (ok: boolean, lastStatus: string) =>
    db
      .update(webhooks)
      .set(ok ? { failures: 0, lastStatus } : { failures: sql`${webhooks.failures} + 1`, active: sql`${webhooks.active} and ${webhooks.failures} + 1 < ${MAX_FAILURES}`, lastStatus })
      .where(eq(webhooks.id, hook.id));
  let status: number;
  try {
    status = await postOut(hook.url, body, { "x-terrastra-signature": signWebhook(secret, body), "x-terrastra-event": p.event.type }, config.WEBHOOKS_ALLOW_PRIVATE);
  } catch (err) {
    await note(false, (err as Error).message.slice(0, 200));
    throw err;
  }
  await note(status >= 200 && status < 300, String(status));
  if (status < 200 || status >= 300) throw new Error(`the webhook answered ${status}`);
}

/* --------------------------------------------------------------- Handlers */

/** A channel that is not set up has no handler, and its jobs wait. */
export function jobHandlers(db: Db, config: Config, secrets: Secrets, mail = openMail(config)): Handlers {
  const ready = channelsReady(config);
  const handlers: Handlers = { webhook: (p: never) => sendWebhook(db, config, secrets, p) };
  if (mail) handlers.email = (m: Message & { to: string }) => mail(messageMail(m, config, secrets));
  if (ready.telegram) {
    handlers.telegram = async (m: Message & { chat: string }) => {
      await telegram(config, "sendMessage", { chat_id: m.chat, text: `${m.title}\n${m.body}\n${config.SITE_URL}${m.href}`, link_preview_options: { is_disabled: true } });
    };
  }
  if (ready.push) {
    const vapid = { subject: config.SITE_URL.startsWith("https:") ? config.SITE_URL : "mailto:admin@localhost", publicKey: config.VAPID_PUBLIC_KEY!, privateKey: config.VAPID_PRIVATE_KEY! };
    handlers.push = async (m: Message & { endpoint: string }) => {
      const [sub] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, m.endpoint));
      if (!sub) return;
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify({ title: m.title, body: m.body, href: m.href }), { vapidDetails: vapid, TTL: 86_400, timeout: 15_000 });
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status !== 404 && status !== 410) throw err;
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, m.endpoint)); // the browser withdrew it
      }
    };
  }
  return handlers;
}
