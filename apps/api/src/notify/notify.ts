// Writes notifications, and queues a copy for each channel the person has set up.

import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { contacts, notifications, pushSubscriptions, type Topic } from "../db/schema";
import { enqueue } from "../jobs";

export interface Notice {
  address: string;
  topic: Topic;
  title: string;
  body?: string;
  href: string;
  /** The same address is never told the same key twice. */
  key: string;
}

export interface Message {
  address: string;
  title: string;
  body: string;
  href: string;
}

export async function notify(db: Db, list: Notice[]) {
  if (!list.length) return 0;
  const added = await db
    .insert(notifications)
    .values(list.map((n) => ({ ...n, title: n.title.slice(0, 200), body: (n.body ?? "").slice(0, 500) })))
    .onConflictDoNothing()
    .returning();
  if (!added.length) return 0;
  const who = [...new Set(added.map((n) => n.address))];
  const [reach, browsers] = await Promise.all([
    db.select().from(contacts).where(inArray(contacts.address, who)),
    db.select().from(pushSubscriptions).where(inArray(pushSubscriptions.address, who)),
  ]);
  const byAddress = new Map(reach.map((r) => [r.address, r]));
  await enqueue(
    db,
    added.flatMap((n) => {
      const c = byAddress.get(n.address);
      if (c?.muted.includes(n.topic)) return [];
      const message: Message = { address: n.address, title: n.title, body: n.body, href: n.href };
      return [
        ...(c?.email ? [{ kind: "email" as const, key: `email:${n.id}`, payload: { ...message, to: c.email } }] : []),
        ...(c?.telegramChat ? [{ kind: "telegram" as const, key: `telegram:${n.id}`, payload: { ...message, chat: c.telegramChat } }] : []),
        ...browsers
          .filter((b) => b.address === n.address)
          .map((b) => ({ kind: "push" as const, key: `push:${n.id}:${b.endpoint.slice(-40)}`, payload: { ...message, endpoint: b.endpoint } })),
      ];
    }),
  );
  return added.length;
}

export const unreadCount = async (db: Db, address: string) =>
  (await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.address, address), sql`${notifications.readAt} is null`)))[0].n;
