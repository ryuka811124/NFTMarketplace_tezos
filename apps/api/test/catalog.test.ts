import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { COLLECTIONS, DROPS, getItem, getItems } from "@terrastra/shared";
import { testApp } from "./helpers";

describe("catalogue API", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  before(async () => (t = await testApp()));
  after(async () => t.close());

  const get = async (url: string) => {
    const res = await t.app.inject({ method: "GET", url });
    return { status: res.statusCode, body: res.json() };
  };

  test("health reports the engine", async () => {
    assert.deepEqual((await get("/health")).body, { ok: true, db: "pglite" });
  });

  test("collections match the front end's catalogue", async () => {
    const { body } = await get("/v1/collections");
    assert.equal(body.collections.length, COLLECTIONS.length);
    for (const mock of COLLECTIONS) {
      const c = body.collections.find((x: { slug: string }) => x.slug === mock.slug);
      assert.ok(c, mock.slug);
      // Every field the pages read, floor and top offer computed live from listings and offers.
      for (const k of ["name", "category", "floor", "topOffer", "vol1d", "volTotal", "supply", "owners", "royalty", "spark", "traitSpec", "contract"] as const) {
        assert.deepEqual(c[k], mock[k], `${mock.slug}.${k}`);
      }
    }
  });

  test("collections filter by category and 404 on unknown slugs", async () => {
    const { body } = await get("/v1/collections?category=estate");
    assert.ok(body.collections.length > 0);
    assert.ok(body.collections.every((c: { category: string }) => c.category === "estate"));
    assert.equal((await get("/v1/collections/nope")).status, 404);
    assert.equal((await get("/v1/collections?category=boats")).status, 400);
  });

  test("items of a collection equal the mock items", async () => {
    const slug = COLLECTIONS[0].slug;
    const { body } = await get(`/v1/collections/${slug}/items?sort=id&limit=200`);
    // Hours left only exist for listed items; the mock fills them in for every item.
    const mock = [...getItems(slug)]
      .sort((a, b) => a.id - b.id)
      .map((i) => (i.price == null ? { ...i, endsInH: 0 } : i));
    assert.equal(body.total, mock.length);
    assert.deepEqual(body.items, mock);
  });

  test("items sort by price and filter listed, price range and traits", async () => {
    const slug = COLLECTIONS[1].slug;
    const { body } = await get(`/v1/collections/${slug}/items?status=listed&sort=low`);
    const prices = body.items.map((i: { price: number }) => i.price);
    assert.ok(prices.every((p: number | null) => p != null));
    assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
    assert.equal(prices[0], COLLECTIONS[1].floor);

    const any = getItems(slug)[0];
    const trait = any.traits[0];
    const byTrait = (await get(`/v1/collections/${slug}/items?trait=${encodeURIComponent(`${trait.type}:${trait.value}`)}&limit=200`)).body;
    const expected = getItems(slug).filter((i) => i.traits.some((x) => x.type === trait.type && x.value === trait.value));
    assert.equal(byTrait.total, expected.length);

    const cheap = (await get(`/v1/items?max=${COLLECTIONS[1].floor}&collections=${slug}`)).body;
    assert.ok(cheap.items.every((i: { price: number }) => i.price <= COLLECTIONS[1].floor));
  });

  test("items page with offset", async () => {
    const first = (await get("/v1/items?sort=id&limit=5")).body;
    const second = (await get(`/v1/items?sort=id&limit=5&offset=${first.nextOffset}`)).body;
    assert.equal(first.items.length, 5);
    assert.notDeepEqual(first.items[0].key, second.items[0].key);
  });

  test("an item returns listings, offers and its activity", async () => {
    const mock = getItems(COLLECTIONS[2].slug).find((i) => i.price != null && i.topOffer != null)!;
    const { status, body } = await get(`/v1/items/${mock.slug}/${mock.id}`);
    assert.equal(status, 200);
    assert.deepEqual(body.item, getItem(mock.slug, mock.id));
    assert.equal(body.listings[0].price, mock.price);
    assert.equal(body.offers[0].price, mock.topOffer);
    assert.equal((await get(`/v1/items/${mock.slug}/99999999`)).status, 404);
  });

  test("activity is newest first and pages with before", async () => {
    const { body } = await get("/v1/activity?limit=10");
    assert.equal(body.activity.length, 10);
    const ago = body.activity.map((a: { agoMin: number }) => a.agoMin);
    assert.deepEqual(ago, [...ago].sort((a, b) => a - b));
    const next = (await get(`/v1/activity?limit=10&before=${body.nextBefore}`)).body;
    assert.equal(next.activity.length, 10);
  });

  test("drops keep their schedule", async () => {
    const { body } = await get("/v1/drops");
    assert.equal(body.drops.length, DROPS.length);
    for (const mock of DROPS) {
      const d = body.drops.find((x: { slug: string }) => x.slug === mock.slug);
      assert.ok(Math.abs(d.startsInSec - mock.startsInSec) <= 5, mock.slug);
      assert.equal(d.price, mock.price);
    }
  });

  test("search finds collections and items", async () => {
    const name = COLLECTIONS[0].name;
    const { body } = await get(`/v1/search?q=${encodeURIComponent(name.slice(0, 5))}`);
    assert.ok(body.collections.some((c: { slug: string }) => c.slug === COLLECTIONS[0].slug));
    assert.equal((await get("/v1/search?q=a")).status, 400);
    assert.equal((await get("/v1/search?q=%25%25")).body.collections.length, 0);
  });

  test("an account lists the items it holds", async () => {
    const mock = getItems(COLLECTIONS[0].slug)[0];
    const { body } = await get(`/v1/accounts/${mock.owner}/items`);
    assert.ok(body.items.some((i: { key: string }) => i.key === mock.key));
    assert.equal((await get("/v1/accounts/not-an-address/items")).status, 400);
  });
});
