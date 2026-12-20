// Reads, checks, fingerprints and resizes images.

import sharp, { type Metadata } from "sharp";

export class Rejected extends Error {
  statusCode = 422;
}

const MIME: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };
/** A small file can unpack to a huge picture, so the size in pixels is limited too. */
const MAX_PIXELS = 100_000_000;
const open = (data: Buffer, animated = false) => sharp(data, { limitInputPixels: MAX_PIXELS, animated, failOn: "error" });

/** SVG is a program as much as a picture: refuse scripts, HTML and outside links. */
function checkSvg(data: Buffer) {
  const text = data.toString("utf8");
  const bad =
    /<\s*(script|foreignObject|iframe|embed|object|audio|video|handler|set\b[^>]*\bon)/i.test(text) ||
    /\son[a-z]+\s*=/i.test(text) ||
    /<!ENTITY|<!DOCTYPE[^>]*\[/i.test(text) ||
    /(?:javascript|vbscript)\s*:/i.test(text) ||
    /\bhref\s*=(?!\s*["']?\s*(?:#|data:image\/(?:png|jpeg|gif|webp)))/i.test(text) ||
    /url\((?!\s*["']?\s*#)/i.test(text) ||
    /@import/i.test(text);
  if (bad) throw new Rejected("This SVG contains scripts or links to other files. Export it as a plain SVG, or as PNG.");
}

export interface ImageInfo {
  mime: string;
  width: number;
  height: number;
  /** 64-bit perceptual hash, in hex: similar pictures differ in few bits. */
  phash: string;
}

/** The type comes from the content. The file's name and stated type are ignored. */
export async function inspect(data: Buffer): Promise<ImageInfo> {
  let meta: Metadata;
  try {
    meta = await open(data).metadata();
  } catch {
    throw new Rejected("This file is not an image that can be read. Use PNG, JPG, GIF, WEBP or SVG.");
  }
  const mime = MIME[meta.format ?? ""];
  if (!mime || !meta.width || !meta.height) throw new Rejected("Use a PNG, JPG, GIF, WEBP or SVG image.");
  if (mime === "image/svg+xml") checkSvg(data);
  try {
    // Decoding every pixel finds truncated and booby-trapped files.
    return { mime, width: meta.width, height: meta.height, phash: await fingerprint(data) };
  } catch {
    throw new Rejected("This image is damaged or too large in pixels.");
  }
}

const N = 32;
const COS = Array.from({ length: 8 }, (_, u) => Array.from({ length: N }, (_, x) => Math.cos(((2 * x + 1) * (u + 1) * Math.PI) / (2 * N))));

/**
 * A DCT hash: which of the 64 slowest waves in the picture are stronger than
 * the median. Resizing and recompressing change the fast waves, not these.
 */
export async function fingerprint(data: Buffer): Promise<string> {
  const px = await open(data).flatten({ background: "#808080" }).greyscale().resize(N, N, { fit: "fill" }).raw().toBuffer();
  const waves: number[] = [];
  for (let v = 0; v < 8; v++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) sum += px[y * N + x] * COS[u][x] * COS[v][y];
      waves.push(sum);
    }
  }
  const sorted = [...waves].sort((p, q) => p - q);
  const median = (sorted[31] + sorted[32]) / 2;
  return BigInt(`0b${waves.map((w) => (w > median ? "1" : "0")).join("")}`).toString(16).padStart(16, "0");
}

/**
 * Hashes this close are the same picture resized, recompressed or lightly
 * edited. Measured on 51 of the demo photos: copies differed in at most 10 bits,
 * and no two different photos in fewer than 18.
 */
export const SAME_PICTURE = 10;

/** Widths served, so one picture has few cached copies. */
const WIDTHS = [64, 128, 256, 384, 512, 640, 800, 1024, 1280, 1600];
export const snapWidth = (w: number) => WIDTHS.find((x) => x >= w) ?? 1600;

export async function resize(data: Buffer, width: number): Promise<Buffer> {
  const frames = (await open(data).metadata()).pages ?? 1;
  return open(data, frames > 1 && frames <= 120)
    .rotate()
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: 80, effort: 3 })
    .toBuffer();
}
