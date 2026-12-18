import { test } from "node:test";
import assert from "node:assert/strict";
import { COLLECTIONS, DROP_PHOTOS, NFT_PHOTOS, WORLD_PHOTOS, getItems } from "../src/index";

test("every photo id is used exactly once", () => {
  const ids = [
    ...Object.values(NFT_PHOTOS).flat(),
    ...Object.values(DROP_PHOTOS),
    ...Object.values(WORLD_PHOTOS).flat(),
  ];
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(dupes, []);
});

test("every collection has photos and unique token ids", () => {
  for (const c of COLLECTIONS) {
    assert.ok(NFT_PHOTOS[c.slug]?.length > 1, `${c.slug} has no token photos`);
    const ids = getItems(c.slug).map((i) => i.id);
    assert.equal(new Set(ids).size, ids.length, `${c.slug} repeats a token id`);
  }
});

test("the cheapest listing equals the collection floor", () => {
  for (const c of COLLECTIONS) {
    const prices = getItems(c.slug).flatMap((i) => (i.price == null ? [] : [i.price]));
    if (prices.length) assert.equal(Math.min(...prices), c.floor, c.slug);
  }
});
