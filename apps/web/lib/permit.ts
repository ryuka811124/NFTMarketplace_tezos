// Gets a permit to mint from a guarded drop: answers the API's puzzle, which
// costs a visitor a few seconds and a farm of wallets a lot of them.

import { api } from "./api";
import type { Permit } from "./calls";

/** Does the hash start with this many zero bits? */
const starts = (hash: DataView, bits: number) => hash.getUint32(0) >>> (32 - bits) === 0;

async function answer(puzzle: string, index: number, bits: number) {
  const text = new TextEncoder();
  const batch = 256;
  for (let from = 0; ; from += batch) {
    const hashes = await Promise.all(Array.from({ length: batch }, (_, i) => crypto.subtle.digest("SHA-256", text.encode(`${puzzle}:${index}:${from + i}`))));
    const found = hashes.findIndex((h) => starts(new DataView(h), bits));
    if (found >= 0) return from + found;
  }
}

export async function getPermit(slug: string): Promise<Permit> {
  const { puzzle, count, bits } = await api.dropPuzzle(slug);
  const answers: number[] = [];
  for (let i = 0; i < count; i++) answers.push(await answer(puzzle, i, bits));
  return api.dropPermit(slug, { puzzle, answers });
}
