// The media library: takes uploads in, serves them resized, and pins what
// becomes part of a token.

import { and, eq, lt, ne, sql } from "drizzle-orm";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { media, profiles } from "../db/schema";
import type { Blobs } from "./blobs";
import { cidOf, isRawCid } from "./cid";
import { inspect, Rejected, resize, SAME_PICTURE } from "./images";
import type { Pin, Pinner } from "./pin";
import { clamScan } from "./scan";

export type MediaRow = typeof media.$inferSelect;

export class Unavailable extends Error {
  constructor(message: string, public statusCode: number) {
    super(message);
  }
}

const MAX_REMOTE = 50 * 1024 * 1024;

export function mediaLibrary(db: Db, blobs: Blobs, pinner: Pinner, config: Config) {
  const distance = (phash: string) => sql<number>`bit_count(('x' || ${media.phash})::bit(64) # ('x' || ${phash}::text)::bit(64))::int`;
  const find = async (cid: string) => (await db.select().from(media).where(eq(media.cid, cid)))[0];

  /** Check an image and keep it. Nothing is put on IPFS yet. */
  async function add(data: Buffer, uploader: string): Promise<{ file: MediaRow; similar: { cid: string; uploader: string }[] }> {
    if (!data.length) throw new Rejected("The file is empty.");
    const info = await inspect(data);
    if (config.CLAMAV_ADDRESS) {
      const virus = await clamScan(config.CLAMAV_ADDRESS, data);
      if (virus) throw new Rejected(`The virus scanner refused this file (${virus}).`);
    }
    const cid = cidOf(data);
    const alike = await db
      .select({ cid: media.cid, uploader: media.uploader, status: media.status })
      .from(media)
      .where(and(eq(media.kind, "image"), ne(media.cid, cid), sql`${distance(info.phash)} <= ${SAME_PICTURE}`))
      .limit(20);
    const known = await find(cid);
    if (known?.status === "blocked" || alike.some((x) => x.status === "blocked")) {
      throw new Rejected("This picture matches one that was removed after a report, so it cannot be used.");
    }
    await blobs.put(`original/${cid}`, data);
    await db
      .insert(media)
      .values({ cid, kind: "image", mime: info.mime, bytes: data.length, width: info.width, height: info.height, phash: info.phash, uploader })
      .onConflictDoNothing();
    const similar = [...alike, ...(known ? [known] : [])].filter((x) => x.uploader !== uploader).map((x) => ({ cid: x.cid, uploader: x.uploader }));
    return { file: (await find(cid))!, similar };
  }

  /** Store bytes made here (a thumbnail, token metadata) and pin them. */
  async function publish(data: Buffer, f: { mime: string; kind: "image" | "metadata"; uploader: string; name: string; width?: number; height?: number }): Promise<string> {
    const cid = cidOf(data);
    await blobs.put(`original/${cid}`, data);
    await db
      .insert(media)
      .values({ cid, kind: f.kind, mime: f.mime, bytes: data.length, width: f.width, height: f.height, uploader: f.uploader })
      .onConflictDoNothing();
    await pin(cid, f.name, data);
    return cid;
  }

  /**
   * Pin with every provider. One that takes the file itself must succeed, or
   * the token would point at nothing. The others are tried again later.
   */
  async function pin(cid: string, name: string, data?: Buffer): Promise<Pin[]> {
    const row = await find(cid);
    if (!row) throw new Unavailable("unknown file", 404);
    const bytes = data ?? (await blobs.get(`original/${cid}`));
    if (!bytes) throw new Unavailable("the stored copy is missing", 500);
    const held = new Map(row.pins.map((p) => [p.provider, p]));
    const todo = pinner.providers.filter((p) => !["pinned", "queued"].includes(held.get(p)?.status ?? ""));
    // The service fetches from the others, so it goes last.
    for (const group of [todo.filter((p) => p !== "service"), todo.filter((p) => p === "service")]) {
      for (const p of await Promise.all(group.map((x) => pinner.pin(x, cid, name, bytes)))) held.set(p.provider, p);
    }
    const pins = [...held.values()];
    await db.update(media).set({ pins }).where(eq(media.cid, cid));
    if (!pins.some((p) => p.status === "pinned" && p.provider !== "service")) {
      throw new Unavailable("The file could not be stored on IPFS. Try again shortly.", 502);
    }
    return pins;
  }

  /** Bring unfinished pins up to date, and forget uploads that were never used. */
  async function maintain(now = new Date()) {
    const open = await db
      .select()
      .from(media)
      .where(sql`${media.pins} @> '[{"status":"queued"}]' or ${media.pins} @> '[{"status":"failed"}]'`)
      .limit(50);
    for (const row of open) {
      const pins = await Promise.all(row.pins.map((p) => (p.status === "queued" ? pinner.check(p) : p)));
      await db.update(media).set({ pins }).where(eq(media.cid, row.cid));
      if (pins.some((p) => p.status === "failed")) await pin(row.cid, row.cid).catch(() => {});
    }
    const old = await db
      .select({ cid: media.cid })
      .from(media)
      .where(
        and(
          lt(media.createdAt, new Date(now.getTime() - 7 * 86_400_000)),
          eq(media.status, "ok"),
          sql`jsonb_array_length(${media.pins}) = 0`,
          sql`not exists (select 1 from ${profiles} where ${profiles.avatarUrl} = 'ipfs://' || ${media.cid})`,
        ),
      )
      .limit(200);
    for (const { cid } of old) {
      await blobs.delete(`original/${cid}`);
      await db.delete(media).where(eq(media.cid, cid));
    }
    return { checked: open.length, removed: old.length };
  }

  /* ------------------------------------------------------------ Serving */

  async function fromGateways(path: string): Promise<Buffer> {
    for (const gateway of config.IPFS_GATEWAYS) {
      try {
        const res = await fetch(`${gateway}/${path}`, { signal: AbortSignal.timeout(20_000) });
        if (!res.ok || !res.body) continue;
        const parts: Uint8Array[] = [];
        let size = 0;
        for await (const part of res.body) {
          size += part.length;
          if (size > MAX_REMOTE) throw new Error("too large");
          parts.push(part);
        }
        const data = Buffer.concat(parts);
        // The CID is the proof of the content, where it can be checked.
        if (isRawCid(path) && cidOf(data) !== path) continue;
        return data;
      } catch {
        // try the next gateway
      }
    }
    throw new Unavailable("this file could not be found on IPFS", 404);
  }

  const key = (path: string) => path.replace(/[^\w-]/g, "_").slice(0, 180);
  const running = new Map<string, Promise<Buffer>>();
  /** The same picture asked for twice at once is made once. */
  const shared = (name: string, make: () => Promise<Buffer>) => {
    let job = running.get(name);
    if (!job) {
      job = make().finally(() => running.delete(name));
      running.set(name, job);
    }
    return job;
  };

  /** The file as it is: ours, kept from before, or from a gateway. */
  const original = (path: string) =>
    shared(`o ${path}`, async () => {
      const here = (await blobs.get(`original/${key(path)}`)) ?? (await blobs.get(`remote/${key(path)}`));
      if (here) return here;
      const data = await fromGateways(path);
      await blobs.put(`remote/${key(path)}`, data);
      return data;
    });

  const sized = (path: string, width: number) =>
    shared(`${width} ${path}`, async () => {
      const name = `sized/${width}/${key(path)}`;
      const made = await blobs.get(name);
      if (made) return made;
      const source = await original(path);
      const data = await resize(source, width).catch(() => {
        throw new Unavailable("this file is not an image", 415);
      });
      await blobs.put(name, data);
      return data;
    });

  return { add, publish, pin, maintain, find, original, sized };
}

export type MediaLibrary = ReturnType<typeof mediaLibrary>;
