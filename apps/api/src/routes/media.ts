// Uploads, token metadata, and the image proxy every picture on the site uses.

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Config } from "../config";
import { CID } from "../media/cid";
import { resize, snapWidth } from "../media/images";
import { Unavailable, type MediaLibrary } from "../media/library";
import { tzip21, type Rendition } from "../media/metadata";
import type { Pinner } from "../media/pin";
import { requireAccount } from "./account";
import sharp from "sharp";

const line = (max: number) => z.string().trim().min(1).max(max);

const Draft = z.object({
  cid: z.string().regex(CID),
  name: line(100),
  description: z.string().trim().max(5_000).default(""),
  attributes: z.array(z.object({ name: line(50), value: line(100) })).max(30).default([]),
  editions: z.number().int().min(1).max(10_000),
  royaltyBps: z.number().int().min(0).max(2_500),
  tags: z.array(line(30)).max(10).default([]),
  game: line(50).optional(),
});

/** What may be shown as it is. Anything else is offered as a download. */
const SHOWN = /^(image\/(png|jpeg|gif|webp|svg\+xml)|application\/json)$/;

export function mediaRoutes(app: FastifyInstance, library: MediaLibrary, pinner: Pinner, config: Config) {
  const limit = Math.round(config.MEDIA_MAX_MB * 1024 * 1024);
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: limit }, (_req, body, done) => done(null, body));

  /** The body is the file itself. Its type is read from the content. */
  app.post("/v1/media", { bodyLimit: limit, preHandler: requireAccount, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: "send the file as application/octet-stream" });
    const { file, similar } = await library.add(req.body, req.account!);
    return { cid: file.cid, uri: `ipfs://${file.cid}`, mime: file.mime, bytes: file.bytes, width: file.width, height: file.height, similar };
  });

  /** Make the smaller versions, write the metadata, and pin all of it. The answer's URI goes into the token. */
  app.post("/v1/metadata", { preHandler: requireAccount, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const d = Draft.parse(req.body);
    if (!pinner.ready) return reply.code(503).send({ error: "IPFS storage is not set up on this server, so nothing can be minted yet." });
    const artifact = await library.find(d.cid);
    if (!artifact || artifact.kind !== "image" || artifact.uploader !== req.account) return reply.code(404).send({ error: "upload the picture first" });
    if (artifact.status === "blocked") return reply.code(422).send({ error: "This picture was removed after a report." });

    const source = await library.original(d.cid);
    const rendition = async (width: number): Promise<Rendition> => {
      // A picture that is already small and widely supported needs no second copy.
      if (artifact.width! <= width && artifact.mime !== "image/svg+xml") return artifact as Rendition;
      const data = await resize(source, width);
      const size = await sharp(data).metadata();
      const cid = await library.publish(data, { mime: "image/webp", kind: "image", uploader: req.account!, name: `${d.name} (${width}px)`, width: size.width, height: size.height });
      return { cid, mime: "image/webp", bytes: data.length, width: size.width!, height: size.height! };
    };
    await library.pin(d.cid, d.name, source);
    const [display, thumbnail] = [await rendition(1280), await rendition(384)];
    const metadata = tzip21({ ...d, creator: req.account! }, artifact, display, thumbnail);
    const cid = await library.publish(Buffer.from(JSON.stringify(metadata)), { mime: "application/json", kind: "metadata", uploader: req.account!, name: `${d.name}.json` });
    return { uri: `ipfs://${cid}`, metadata, pins: (await library.find(cid))!.pins.map(({ provider, status }) => ({ provider, status })) };
  });

  /** /v1/media/<cid>[/path]?w=640: an IPFS file, resized to WebP when w is given. */
  app.get<{ Params: { "*": string }; Querystring: { w?: string } }>("/v1/media/*", { config: { rateLimit: { max: 2_000, timeWindow: "1 minute" } } }, async (req, reply) => {
    const path = req.params["*"];
    const [cid, ...rest] = path.split("/");
    if (!CID.test(cid) || rest.some((p) => !p || p.startsWith(".")) || path.length > 300) return reply.code(400).send({ error: "not an IPFS address" });
    const w = z.coerce.number().int().min(1).max(4_000).optional().parse(req.query.w);
    const row = await library.find(cid);
    if (row?.status === "blocked") return reply.code(451).send({ error: "This file was removed after a report." });

    const tag = `"${cid.slice(-16)}-${w ? snapWidth(w) : 0}"`;
    reply.headers({
      "cache-control": "public, max-age=31536000, immutable",
      etag: tag,
      "x-content-type-options": "nosniff",
      // If a file is opened on its own it can run nothing and load nothing.
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      "cross-origin-resource-policy": "cross-origin",
    });
    if (req.headers["if-none-match"] === tag) return reply.code(304).send();
    try {
      const where = rest.length ? `${cid}/${rest.map(encodeURIComponent).join("/")}` : cid;
      if (w) return reply.type("image/webp").send(await library.sized(where, snapWidth(w)));
      const data = await library.original(where);
      const mime = row?.mime ?? (await sharp(data).metadata().then((m) => `image/${m.format === "svg" ? "svg+xml" : m.format}`, () => ""));
      if (SHOWN.test(mime)) return reply.type(mime).send(data);
      return reply.type("application/octet-stream").header("content-disposition", "attachment").send(data);
    } catch (err) {
      // A failure may pass; do not let browsers keep it for a year.
      reply.header("cache-control", "public, max-age=60").removeHeader("etag");
      if (err instanceof Unavailable) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });
}
