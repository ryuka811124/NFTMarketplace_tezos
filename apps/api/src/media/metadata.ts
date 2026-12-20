// Token metadata in the TZIP-21 layout, which objkt, wallets and explorers read.

import type { MediaRow } from "./library";

export interface TokenDraft {
  name: string;
  description: string;
  attributes: { name: string; value: string }[];
  editions: number;
  royaltyBps: number;
  creator: string;
  tags: string[];
  /** Where a game item works, such as "Chess". */
  game?: string;
}

export interface Rendition {
  cid: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
}

export function tzip21(d: TokenDraft, artifact: MediaRow, display: Rendition, thumbnail: Rendition, now = new Date()) {
  const uri = (cid: string) => `ipfs://${cid}`;
  const format = (f: { cid: string; mime: string; bytes: number; width: number | null; height: number | null }) => ({
    uri: uri(f.cid),
    mimeType: f.mime,
    fileSize: f.bytes,
    ...(f.width && f.height ? { dimensions: { value: `${f.width}x${f.height}`, unit: "px" } } : {}),
  });
  const formats = [artifact, display, thumbnail].filter((f, i, all) => all.findIndex((x) => x.cid === f.cid) === i).map(format);
  return {
    name: d.name,
    description: d.description,
    decimals: "0",
    isBooleanAmount: d.editions === 1,
    artifactUri: uri(artifact.cid),
    displayUri: uri(display.cid),
    thumbnailUri: uri(thumbnail.cid),
    mimeType: artifact.mime,
    formats,
    attributes: [...d.attributes, ...(d.game ? [{ name: "Usable in", value: d.game }] : [])],
    creators: [d.creator],
    minter: d.creator,
    tags: d.tags,
    date: now.toISOString(),
    // Four decimals: one basis point is 1.
    royalties: { decimals: 4, shares: { [d.creator]: d.royaltyBps } },
  };
}
