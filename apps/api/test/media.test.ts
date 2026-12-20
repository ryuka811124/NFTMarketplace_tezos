import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { media } from "../src/db/schema";
import { cidOf } from "../src/media/cid";
import { mediaLibrary } from "../src/media/library";
import { openPinner } from "../src/media/pin";
import { signIn, testApp } from "./helpers";

/** A picture with structure, so its fingerprint means something. */
const picture = (hue: number, size = 900) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="hsl(${hue},60%,${20 + (hue % 40)}%)"/>${Array.from({ length: 9 }, (_, i) => `<circle cx="${((hue * (i + 3)) % 97) * 9}" cy="${((hue * (i + 7)) % 89) * 10}" r="${60 + i * 22}" fill="hsl(${hue * (i + 2)},80%,${(hue * (i + 1)) % 100}%)"/>`).join("")}</svg>`,
    ),
  );

describe("content identifiers", () => {
  // From ipfs-unixfs-importer 256 KiB chunks, raw leaves, 174 links.
  const bytes = (n: number) => Buffer.from(Uint8Array.from({ length: n }, (_, i) => (i * 31 + (i >> 8)) & 255));
  for (const [n, cid] of [
    [0, "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku"],
    [5, "bafkreibivjlmoj5ttgmrbt7v5q4kxjcsstciurogpdml64f6bhoosm7seq"],
    [262_144, "bafkreicyf2rsjlabvogs5vfihpzfegm2q5hjwrohaneftr2crm6gsnlznm"],
    [262_145, "bafybeidgoqoyg4yhalu6oks2gnsjbs74tnoepwkl77plj4i4rd6lhvt424"],
    [1_000_000, "bafybeif47thwqop25vmml3tn3rekom7ximqq3dk7jh2dyrk7nkksmsqtjq"],
  ] as const) {
    test(`${n} bytes`, () => assert.equal(cidOf(bytes(n)), cid));
  }
});

describe("media", () => {
  let ctx: Awaited<ReturnType<typeof testApp>>;
  let me: Awaited<ReturnType<typeof signIn>>;
  let node: Server;
  const stored = new Map<string, Buffer>();
  const mode = { service: "queued", lie: false, gatewayHits: 0 };

  before(async () => {
    // Stands in for a Kubo node, a pinning service and a gateway.
    node = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks);
      const path = req.url!.split("?")[0];
      if (path === "/api/v0/add") {
        const form = await new Response(body, { headers: { "content-type": req.headers["content-type"]! } }).formData();
        const file = Buffer.from(await (form.get("file") as File).arrayBuffer());
        const cid = mode.lie ? "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku" : cidOf(file);
        stored.set(cid, file);
        return res.end(JSON.stringify({ Hash: cid }));
      }
      if (path.startsWith("/psa/pins")) {
        assert.equal(req.headers.authorization, "Bearer secret");
        return res.end(JSON.stringify({ requestid: "r1", status: mode.service }));
      }
      const file = stored.get(path.slice("/ipfs/".length));
      mode.gatewayHits++;
      if (!file) return res.writeHead(404).end();
      res.end(file);
    }).listen(0, "127.0.0.1");
    await new Promise((r) => node.once("listening", r));
    const url = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
    ctx = await testApp({
      seed: false,
      env: { IPFS_API_URL: url, PINNING_SERVICE_URL: `${url}/psa`, PINNING_SERVICE_TOKEN: "secret", IPFS_GATEWAYS: `${url}/ipfs`, MEDIA_MAX_MB: "1" },
    });
    me = await signIn(ctx.app);
  });
  after(async () => {
    node.close();
    await ctx.close();
  });

  const upload = (body: Buffer, cookies = me.cookies) =>
    ctx.app.inject({ method: "POST", url: "/v1/media", payload: body, headers: { "content-type": "application/octet-stream" }, cookies });

  test("uploads need a signed-in wallet, a real image and a sensible size", async () => {
    const png = await picture(20).png().toBuffer();
    assert.equal((await upload(png, {})).statusCode, 401);
    assert.equal((await upload(Buffer.from("<html>hello</html>"))).statusCode, 422);
    assert.equal((await upload(png.subarray(0, png.length / 2))).statusCode, 422);
    assert.equal((await upload(Buffer.alloc(1_100_000))).statusCode, 413);
  });

  test("an SVG may draw, but not run or fetch anything", async () => {
    const svg = (inner: string) => upload(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="300" height="300">${inner}</svg>`));
    for (const bad of [
      "<script>alert(1)</script>",
      '<rect width="9" height="9" onload="x()"/>',
      "<foreignObject><p>hi</p></foreignObject>",
      '<image href="https://example.com/a.png"/>',
      '<image xlink:href="file:///etc/passwd"/>',
      '<a href="javascript:x"><rect width="9" height="9"/></a>',
      '<rect style="fill:url(https://example.com/x)" width="9" height="9"/>',
    ]) assert.equal((await svg(bad)).statusCode, 422, bad);
    const ok = await svg('<defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><rect fill="url(#g)" width="200" height="90"/><use href="#g"/>');
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().mime, "image/svg+xml");
  });

  test("a picture is minted with TZIP-21 metadata, pinned with two providers", async () => {
    const png = await picture(77, 1500).png().toBuffer();
    const up = (await upload(png)).json();
    assert.equal(up.cid, cidOf(png));
    assert.equal(stored.has(up.cid), false, "nothing is on IPFS before minting");
    const res = await ctx.app.inject({
      method: "POST",
      url: "/v1/metadata",
      cookies: me.cookies,
      payload: { cid: up.cid, name: "Strata", description: "Layers", attributes: [{ name: "Material", value: "Jade" }], editions: 5, royaltyBps: 750, game: "Chess" },
    });
    assert.equal(res.statusCode, 200, res.body);
    const { uri, metadata, pins } = res.json();
    assert.deepEqual(pins, [{ provider: "node", status: "pinned" }, { provider: "service", status: "queued" }]);
    assert.deepEqual(JSON.parse(stored.get(uri.slice(7))!.toString()), metadata);
    assert.equal(metadata.artifactUri, `ipfs://${up.cid}`);
    assert.deepEqual(metadata.royalties, { decimals: 4, shares: { [me.address]: 750 } });
    assert.deepEqual(metadata.creators, [me.address]);
    assert.equal(metadata.isBooleanAmount, false);
    assert.deepEqual(metadata.attributes, [{ name: "Material", value: "Jade" }, { name: "Usable in", value: "Chess" }]);
    assert.deepEqual(metadata.formats.map((f: { dimensions: { value: string } }) => f.dimensions.value), ["1500x1500", "1280x1280", "384x384"]);
    for (const f of metadata.formats) assert.equal(stored.get(f.uri.slice(7))?.length, f.fileSize);

    // Somebody else's upload cannot be minted.
    const other = await signIn(ctx.app, 2);
    const stolen = await ctx.app.inject({ method: "POST", url: "/v1/metadata", cookies: other.cookies, payload: { cid: up.cid, name: "Mine", editions: 1, royaltyBps: 0 } });
    assert.equal(stolen.statusCode, 404);
  });

  test("the queued pin is followed up, and a wrong answer from a provider is an error", async () => {
    const library = mediaLibrary(ctx.database.db, ctx.blobs, openPinner(ctx.config), ctx.config);
    mode.service = "pinned";
    await library.maintain();
    const open = (await ctx.database.db.select().from(media)).flatMap((m) => m.pins).filter((p) => p.status !== "pinned");
    assert.deepEqual(open, []);

    mode.lie = true;
    const cid = (await upload(await picture(131).png().toBuffer())).json().cid;
    const res = await ctx.app.inject({ method: "POST", url: "/v1/metadata", cookies: me.cookies, payload: { cid, name: "x", editions: 1, royaltyBps: 0 } });
    mode.lie = false;
    assert.equal(res.statusCode, 502);
    await library.maintain();
    assert.equal((await library.find(cid)).pins.find((p) => p.provider === "node")?.status, "pinned", "tried again later");
  });

  test("uploads that are never minted are removed after a week", async () => {
    const library = mediaLibrary(ctx.database.db, ctx.blobs, openPinner(ctx.config), ctx.config);
    const cid = (await upload(await picture(200).png().toBuffer())).json().cid;
    await library.maintain();
    assert.ok(await library.find(cid));
    await library.maintain(new Date(Date.now() + 8 * 86_400_000));
    assert.equal(await library.find(cid), undefined);
    assert.equal(await ctx.blobs.get(`original/${cid}`), null);
  });

  test("the proxy resizes, and serves files it does not hold from a gateway once", async () => {
    const jpg = await picture(300).jpeg().toBuffer();
    const cid = cidOf(jpg);
    stored.set(cid, jpg);
    mode.gatewayHits = 0;
    const small = await ctx.app.inject(`/v1/media/${cid}?w=200`);
    assert.equal(small.statusCode, 200, small.body);
    assert.equal(small.headers["content-type"], "image/webp");
    assert.match(String(small.headers["content-security-policy"]), /sandbox/);
    assert.equal((await sharp(small.rawPayload).metadata()).width, 256);
    const whole = await ctx.app.inject(`/v1/media/${cid}`);
    assert.equal(createHash("sha256").update(whole.rawPayload).digest("hex"), createHash("sha256").update(jpg).digest("hex"));
    assert.equal(mode.gatewayHits, 1);
    const again = await ctx.app.inject({ url: `/v1/media/${cid}?w=200`, headers: { "if-none-match": String(small.headers.etag) } });
    assert.equal(again.statusCode, 304);

    // A gateway that sends something else is not believed.
    const fake = cidOf(Buffer.from("the real file"));
    stored.set(fake, Buffer.from("another file"));
    assert.equal((await ctx.app.inject(`/v1/media/${fake}`)).statusCode, 404);
    for (const bad of ["nonsense", `${cid}/../../secret`, "http://169.254.169.254/latest"]) {
      assert.ok([400, 404].includes((await ctx.app.inject(`/v1/media/${bad}`)).statusCode), bad);
    }
  });

  test("a removed picture is not served, and altered copies of it are refused", async () => {
    const png = await picture(43).png().toBuffer();
    const { cid } = (await upload(png)).json();
    const other = await signIn(ctx.app, 2);
    const copy = await upload(await sharp(png).resize(400).jpeg({ quality: 60 }).toBuffer(), other.cookies);
    assert.deepEqual(copy.json().similar, [{ cid, uploader: me.address }], "a look-alike is pointed out");

    await ctx.database.db.update(media).set({ status: "blocked" }).where(eq(media.cid, cid));
    assert.equal((await ctx.app.inject(`/v1/media/${cid}?w=200`)).statusCode, 451);
    assert.equal((await upload(png, other.cookies)).statusCode, 422);
    assert.equal((await upload(await sharp(png).resize(500).webp({ quality: 50 }).toBuffer(), other.cookies)).statusCode, 422);
    assert.equal((await upload(await picture(222).png().toBuffer(), other.cookies)).statusCode, 200, "a different picture is fine");
  });

  test("without a provider, uploads work and minting says why it cannot", async () => {
    const bare = await testApp({ seed: false });
    const who = await signIn(bare.app);
    const up = await bare.app.inject({ method: "POST", url: "/v1/media", payload: await picture(20).png().toBuffer(), headers: { "content-type": "application/octet-stream" }, cookies: who.cookies });
    assert.equal(up.statusCode, 200);
    const res = await bare.app.inject({ method: "POST", url: "/v1/metadata", cookies: who.cookies, payload: { cid: up.json().cid, name: "x", editions: 1, royaltyBps: 0 } });
    assert.equal(res.statusCode, 503);
    assert.equal((await bare.app.inject("/v1/config")).json().media.minting, false);
    await bare.close();
  });
});
