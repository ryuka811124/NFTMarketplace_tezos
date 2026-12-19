// WebSocket /v1/stream: new activity as it is indexed, the latest block, and a
// nudge when the signed-in wallet has a new notification.
//
//   ?collection=<slug>  ?address=<wallet>  ?kind=sale,list
//
// One timer reads the database for every listener, so listeners are cheap and
// the indexer may run in another process.

import type { FastifyInstance } from "fastify";
import { desc, eq, gt, sql } from "drizzle-orm";
import type { Activity } from "@terrastra/shared";
import type { WebSocket } from "ws";
import { z } from "zod";
import { listActivity } from "../catalog";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { activity, indexerState, notifications } from "../db/schema";
import { address, csv } from "./catalog";

interface Listener {
  socket: WebSocket;
  ip: string;
  account: string | null;
  collection?: string;
  address?: string;
  kinds?: string[];
  alive: boolean;
}

const PER_IP = 20;

export function streamRoutes(app: FastifyInstance, db: Db, config: Config, everyMs = 1_500) {
  const listeners = new Set<Listener>();
  let timer: NodeJS.Timeout | null = null;
  let busy = false;
  let last = { activity: 0, notification: 0, level: 0 };
  const send = (l: Listener, data: object) => {
    // Somebody too slow to read what is sent is cut off, not waited for.
    if (l.socket.bufferedAmount > 1_000_000) return l.socket.terminate();
    if (l.socket.readyState === l.socket.OPEN) l.socket.send(JSON.stringify(data));
  };

  const ends = async () => {
    const [[a], [n], [s]] = await Promise.all([
      db.select({ id: sql<number>`coalesce(max(${activity.id}), 0)::int` }).from(activity),
      db.select({ id: sql<number>`coalesce(max(${notifications.id}), 0)::int` }).from(notifications),
      db.select().from(indexerState).where(eq(indexerState.name, "main")),
    ]);
    return { activity: a.id, notification: n.id, level: s?.level ?? 0 };
  };

  async function tick() {
    if (busy || !listeners.size) return;
    busy = true;
    try {
      const now = await ends();
      if (now.activity > last.activity) {
        const { activity: rows } = await listActivity(db, { after: last.activity, limit: 100 });
        for (const row of rows.reverse()) for (const l of listeners) if (wants(l, row)) send(l, { type: "activity", activity: row });
      }
      if (now.notification > last.notification) {
        const rows = await db.select({ address: notifications.address, title: notifications.title, href: notifications.href }).from(notifications).where(gt(notifications.id, last.notification)).orderBy(desc(notifications.id)).limit(500);
        for (const l of listeners) for (const { address, ...n } of rows) if (l.account === address) send(l, { type: "notification", ...n });
      }
      if (now.level > last.level) for (const l of listeners) send(l, { type: "block", level: now.level });
      last = now;
    } catch (err) {
      app.log.error(err);
    } finally {
      busy = false;
    }
  }
  const wants = (l: Listener, a: Activity) =>
    (!l.collection || l.collection === a.slug) && (!l.address || l.address === a.from || l.address === a.to) && (!l.kinds?.length || l.kinds.includes(a.kind));

  const pulse = setInterval(() => {
    for (const l of listeners) {
      if (!l.alive) {
        l.socket.terminate();
        continue;
      }
      l.alive = false;
      l.socket.ping();
    }
  }, 30_000);
  pulse.unref();

  app.get("/v1/stream", { websocket: true }, async (socket, req) => {
    const q = z.object({ collection: z.string().max(100).optional(), address: address.optional(), kind: csv.optional() }).safeParse(req.query);
    if (!q.success) return socket.close(1008, "bad filter");
    if ([...listeners].filter((l) => l.ip === req.ip).length >= PER_IP) return socket.close(1013, "too many connections");
    // Browsers send the session cookie from any page, so only our own pages may use it.
    const trusted = !!req.headers.origin && config.CORS_ORIGINS.includes(req.headers.origin);
    const l: Listener = { socket, ip: req.ip, account: trusted ? req.account : null, collection: q.data.collection, address: q.data.address, kinds: q.data.kind, alive: true };
    socket.on("pong", () => (l.alive = true));
    socket.on("message", () => {}); // nothing to say to us
    socket.on("close", () => {
      listeners.delete(l);
      if (!listeners.size && timer) {
        clearInterval(timer);
        timer = null;
      }
    });
    if (!listeners.size) last = await ends();
    listeners.add(l);
    timer ??= setInterval(tick, everyMs);
    send(l, { type: "hello", level: last.level });
  });

  app.addHook("onClose", async () => {
    clearInterval(pulse);
    if (timer) clearInterval(timer);
    for (const l of listeners) l.socket.terminate();
  });
}
