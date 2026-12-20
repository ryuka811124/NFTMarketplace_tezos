import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { COLLECTIONS, DROPS, getItem, getItems } from "../src/demo/catalogue";
import { rateAt, recordRate } from "../src/rates";
import { testApp } from "./helpers";

const withoutListing = ({ listing: _, ...item }: Record<string, unknown>) => item;

describe("catalogue API", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  before(async () => (t = await testApp()));
  after(async () => t.close());

  const get = async (url: string) => {
    const res = await t.app.inject({ method: "GET", url });
    return { status: res.statusCode, body: res.json() };
  };

  test("health reports the engine", async () => {
    assert.deepEqual((await get("/health")).body, { ok: true, db: process.env.TEST_DATABASE_URL ? "postgres" : "pglite" });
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
    assert.deepEqual(body.items.map(withoutListing), mock);
    for (const i of body.items) assert.equal(i.listing != null, i.price != null, `${i.key} has a listing exactly when it has a price`);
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

  test("items can be fetched by key, for a cart or favourites", async () => {
    const want = [getItems(COLLECTIONS[0].slug)[0].key, getItems(COLLECTIONS[5].slug)[2].key];
    const { body } = await get(`/v1/items?keys=${want.join(",")},nope:1`);
    assert.deepEqual(body.items.map((i: { key: string }) => i.key).sort(), [...want].sort());
    assert.equal((await get("/v1/items?keys=")).body.total, 0);
  });

  test("history has one row a day and ends on today's figures", async () => {
    const c = COLLECTIONS[3];
    const { body } = await get(`/v1/collections/${c.slug}/history?days=30`);
    assert.equal(body.history.length, 30);
    assert.equal(body.history.at(-1).floor, c.floor);
    assert.equal(body.history.at(-1).vol, c.vol1d);
    const { collection } = (await get(`/v1/collections/${c.slug}`)).body;
    const sum = (n: number) => body.history.slice(-n).reduce((a: number, d: { vol: number }) => a + d.vol, 0);
    assert.ok(Math.abs(collection.periods["7d"].vol - sum(7)) < 1e-3);
    assert.ok(Math.abs(collection.periods["30d"].vol - sum(30)) < 1e-3);
    assert.equal((await get("/v1/collections/nope/history")).status, 404);
  });

  test("traits carry their count and floor", async () => {
    const slug = COLLECTIONS[5].slug;
    const { traits } = (await get(`/v1/collections/${slug}/traits`)).body;
    const items = getItems(slug);
    for (const t of traits) {
      const having = items.filter((i) => i.traits.some((x) => x.type === t.type && x.value === t.value));
      const prices = having.flatMap((i) => i.price ?? []);
      assert.equal(t.count, having.length);
      assert.equal(t.floor, prices.length ? Math.min(...prices) : null, `${t.type} ${t.value}`);
    }
  });

  test("highlights are a few listed items of each collection", async () => {
    const { items } = (await get("/v1/highlights?per=2")).body;
    assert.ok(items.every((i: { price: number | null }) => i.price != null));
    for (const c of COLLECTIONS) assert.ok(items.filter((i: { slug: string }) => i.slug === c.slug).length <= 2);
  });

  test("activity filters by several kinds and names its items", async () => {
    const { body } = await get(`/v1/activity?kind=list,offer&limit=20`);
    assert.ok(body.activity.length > 0);
    assert.ok(body.activity.every((a: { kind: string; item: { name: string } }) => ["list", "offer"].includes(a.kind) && a.item.name));
    assert.equal((await get("/v1/activity?kind=party")).status, 400);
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
    assert.deepEqual(withoutListing(body.item), getItem(mock.slug, mock.id));
    assert.equal(body.item.listing.marketplace, "demo");
    assert.equal(body.listings[0].price, mock.price);
    assert.equal(body.holders[0].owner, mock.owner);
    assert.equal(body.offers.find((o: { kind: string }) => o.kind === "item").price, mock.topOffer);
    assert.equal(body.priceHistory.at(-1).price != null, true);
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

  test("search forgives typos and looks at places, traits and token ids", async () => {
    const first = async (q: string) => (await get(`/v1/search?q=${encodeURIComponent(q)}`)).body;
    assert.equal((await first("cascde hose")).collections[0].slug, "cascade-house");
    assert.equal((await first("Scottsdale")).collections[0].slug, "cascade-house");
    assert.equal((await first("Okonkwo")).creators[0].name, "Mira Okonkwo");
    const obsidian = (await first("obsidian")).items;
    assert.ok(obsidian.length > 0 && obsidian[0].traits.some((t: { value: string }) => t.value === "Obsidian"));
    assert.equal((await first("zzzzqqqq")).collections.length, 0);
  });

  test("one address is limited, and the web server is not", async () => {
    const limited = await testApp({ env: { RATE_LIMIT: "3", WEB_SERVER_KEY: "a-key-for-the-web-server" } });
    const ask = async (headers = {}) => (await limited.app.inject({ url: "/health", headers })).statusCode;
    assert.deepEqual([await ask(), await ask(), await ask(), await ask()], [200, 200, 200, 429]);
    assert.equal(await ask({ "x-web-server-key": "a-key-for-the-web-server" }), 200);
    assert.equal(await ask({ "x-web-server-key": "something else" }), 429);
    await limited.close();
  });

  test("config reports the fee and the latest XTZ rate", async () => {
    assert.equal((await get("/v1/config")).body.xtzUsd.at, null);
    await recordRate(t.database.db, 0.31, new Date("2026-12-19T10:00:30Z"));
    await recordRate(t.database.db, 0.33, new Date("2026-12-19T10:05:00Z"));
    const { body } = await get("/v1/config");
    assert.deepEqual(body.xtzUsd, { usd: 0.33, at: "2026-12-19T10:05:00.000Z" });
    assert.equal(body.feeBps, 150);
    assert.equal(await rateAt(t.database.db, new Date("2026-12-19T10:03:00Z")), 0.31);
    assert.equal(await rateAt(t.database.db, new Date("2026-12-01T00:00:00Z")), null);
    await assert.rejects(recordRate(t.database.db, Number.NaN));
  });

  test("an account lists the items it holds", async () => {
    const mock = getItems(COLLECTIONS[0].slug)[0];
    const { body } = await get(`/v1/accounts/${mock.owner}/items`);
    assert.ok(body.items.some((i: { key: string }) => i.key === mock.key));
    assert.equal((await get("/v1/accounts/not-an-address/items")).status, 400);
  });
});
