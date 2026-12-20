// The IPFS content identifier of a file, worked out here rather than taken from
// a pinning provider, so the answer of every provider can be checked.
//
// The layout is the one Pinata and `ipfs add --cid-version=1` use: 256 KiB
// chunks as raw blocks, joined by nodes of up to 174 links, SHA-256, CIDv1.

import { createHash } from "node:crypto";

const CHUNK = 256 * 1024;
const LINKS = 174;
const RAW = 0x55;
const DAG_PB = 0x70;

const varint = (n: number) => {
  const out: number[] = [];
  while (n > 127) {
    out.push((n % 128) + 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return Buffer.from(out);
};
const field = (no: number, data: Buffer) => Buffer.concat([varint(no * 8 + 2), varint(data.length), data]);
const number = (no: number, n: number) => Buffer.concat([varint(no * 8), varint(n)]);
const cidBytes = (codec: number, block: Buffer) => Buffer.concat([Buffer.from([1, codec, 0x12, 0x20]), createHash("sha256").update(block).digest()]);

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
function base32(buf: Buffer) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return bits ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

interface Part {
  cid: Buffer;
  /** Bytes of the file under this block. */
  size: number;
  /** Bytes of every block under this one, itself included. */
  total: number;
}

function join(parts: Part[]): Part {
  const size = parts.reduce((a, p) => a + p.size, 0);
  const unixfs = Buffer.concat([number(1, 2), number(3, size), ...parts.map((p) => number(4, p.size))]);
  const links = parts.map((p) => field(2, Buffer.concat([field(1, p.cid), field(2, Buffer.alloc(0)), number(3, p.total)])));
  const block = Buffer.concat([...links, field(1, unixfs)]);
  return { cid: cidBytes(DAG_PB, block), size, total: block.length + parts.reduce((a, p) => a + p.total, 0) };
}

export function cidOf(file: Buffer): string {
  let parts: Part[] = [];
  for (let i = 0; i === 0 || i < file.length; i += CHUNK) {
    const block = file.subarray(i, i + CHUNK);
    parts.push({ cid: cidBytes(RAW, block), size: block.length, total: block.length });
  }
  while (parts.length > 1) {
    const next: Part[] = [];
    for (let i = 0; i < parts.length; i += LINKS) next.push(join(parts.slice(i, i + LINKS)));
    parts = next;
  }
  return `b${base32(parts[0].cid)}`;
}

/** CIDv0 and base32 CIDv1. */
export const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58})$/;
/** A CID of one raw block names the hash of the content itself. */
export const isRawCid = (cid: string) => cid.startsWith("bafkrei");
