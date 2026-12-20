import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { InMemorySigner } from "@taquito/signer";
import { b58Encode, PrefixV2 } from "@taquito/utils";
import { sql } from "drizzle-orm";
import { COLLECTIONS, getItems } from "../src/demo/catalogue";
import { micheline } from "../src/auth";
import { testApp } from "./helpers";

async function newWallet(curve: "ed25519" | "secp256k1" = "ed25519") {
  const prefix = curve === "ed25519" ? PrefixV2.Ed25519Seed : PrefixV2.Secp256k1SecretKey;
  const signer = new InMemorySigner(b58Encode(randomBytes(32), prefix));
  return { signer, address: await signer.publicKeyHash(), publicKey: await signer.publicKey() };
}

describe("wallet sign-in and account", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  before(async () => (t = await testApp()));
  after(async () => t.close());

  const call = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, opts: { body?: object; cookie?: string } = {}) => {
    const res = await t.app.inject({ method, url, payload: opts.body, headers: opts.cookie ? { cookie: opts.cookie } : {} });
    return { status: res.statusCode, body: res.body ? res.json() : null, setCookie: res.headers["set-cookie"] };
  };

  async function signIn(wallet: Awaited<ReturnType<typeof newWallet>>, signWith = wallet) {
    const { body: challenge } = await call("POST", "/v1/auth/nonce", { body: { address: wallet.address } });
    const { prefixSig } = await signWith.signer.sign(micheline(challenge.message));
    const res = await call("POST", "/v1/auth/verify", {
      body: { address: wallet.address, nonce: challenge.nonce, publicKey: signWith.publicKey, signature: prefixSig },
    });
    const cookie = String(res.setCookie ?? "").split(";")[0];
    return { ...res, cookie, challenge, signature: prefixSig };
  }

  test("the challenge is a readable one-line message for this address", async () => {
    const w = await newWallet();
    const { status, body } = await call("POST", "/v1/auth/nonce", { body: { address: w.address } });
    assert.equal(status, 200);
    assert.match(body.message, /^Tezos Signed Message: localhost:3000 \S+ Sign in to Terrastra with tz1/);
    assert.ok(body.message.includes(body.nonce));
    assert.doesNotMatch(body.message, /\n/);
    assert.equal((await call("POST", "/v1/auth/nonce", { body: { address: "nope" } })).status, 400);
    const badChecksum = w.address.slice(0, -1) + (w.address.endsWith("a") ? "b" : "a");
    assert.equal((await call("POST", "/v1/auth/nonce", { body: { address: badChecksum } })).status, 400);
  });

  test("an ed25519 wallet signs in and manages its account", async () => {
    const w = await newWallet();
    const res = await signIn(w);
    assert.equal(res.status, 200);
    assert.match(String(res.setCookie), /terrastra_session=.+HttpOnly/i);
    const { cookie } = res;

    const me = await call("GET", "/v1/me", { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.profile.address, w.address);

    const saved = await call("PUT", "/v1/me/profile", { cookie, body: { displayName: "Ada", bio: "Collector", links: { website: "https://example.com" } } });
    assert.equal(saved.body.profile.displayName, "Ada");
    assert.equal((await call("GET", `/v1/profiles/${w.address}`)).body.profile.bio, "Collector");
    assert.equal((await call("PUT", "/v1/me/profile", { cookie, body: { avatarUrl: "javascript:alert(1)" } })).status, 400);

    const slug = COLLECTIONS[0].slug;
    assert.equal((await call("PUT", `/v1/me/watchlist/${slug}`, { cookie })).status, 200);
    assert.equal((await call("PUT", "/v1/me/watchlist/nope", { cookie })).status, 404);

    const item = getItems(slug)[0];
    const first = await call("PUT", `/v1/me/likes/${slug}/${item.id}`, { cookie });
    const again = await call("PUT", `/v1/me/likes/${slug}/${item.id}`, { cookie });
    assert.equal(first.body.likes, item.likes + 1);
    assert.equal(again.body.likes, item.likes + 1, "liking twice counts once");

    const after = await call("GET", "/v1/me", { cookie });
    assert.deepEqual(after.body.watchlist, [slug]);
    assert.deepEqual(after.body.likes, [item.key]);

    assert.equal((await call("DELETE", `/v1/me/likes/${slug}/${item.id}`, { cookie })).body.likes, item.likes);
    assert.equal((await call("DELETE", `/v1/me/watchlist/${slug}`, { cookie })).status, 200);

    assert.equal((await call("POST", "/v1/auth/logout", { cookie })).status, 200);
    assert.equal((await call("GET", "/v1/me", { cookie })).status, 401);
  });

  test("a secp256k1 (tz2) wallet signs in", async () => {
    const w = await newWallet("secp256k1");
    assert.match(w.address, /^tz2/);
    assert.equal((await signIn(w)).status, 200);
  });

  test("a signature cannot be replayed", async () => {
    const w = await newWallet();
    const first = await signIn(w);
    assert.equal(first.status, 200);
    const replay = await call("POST", "/v1/auth/verify", {
      body: { address: w.address, nonce: first.challenge.nonce, publicKey: w.publicKey, signature: first.signature },
    });
    assert.equal(replay.status, 401);
  });

  test("another wallet's key cannot sign in for an address", async () => {
    const victim = await newWallet();
    const attacker = await newWallet();
    const res = await signIn(victim, attacker);
    assert.equal(res.status, 401);
    assert.equal(res.body.error, "public key does not match the address");
  });

  test("a forged signature is refused", async () => {
    const w = await newWallet();
    const { body: challenge } = await call("POST", "/v1/auth/nonce", { body: { address: w.address } });
    const { prefixSig } = await w.signer.sign(micheline(challenge.message + " tampered"));
    const res = await call("POST", "/v1/auth/verify", { body: { address: w.address, nonce: challenge.nonce, publicKey: w.publicKey, signature: prefixSig } });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, "bad signature");
  });

  test("an expired challenge is refused", async () => {
    const w = await newWallet();
    const { body: challenge } = await call("POST", "/v1/auth/nonce", { body: { address: w.address } });
    await t.database.db.execute(sql`UPDATE auth_nonces SET expires_at = now() - interval '1 minute' WHERE nonce = ${challenge.nonce}`);
    const { prefixSig } = await w.signer.sign(micheline(challenge.message));
    const res = await call("POST", "/v1/auth/verify", { body: { address: w.address, nonce: challenge.nonce, publicKey: w.publicKey, signature: prefixSig } });
    assert.equal(res.status, 401);
  });

  test("account routes need a session", async () => {
    assert.equal((await call("GET", "/v1/me")).status, 401);
    assert.equal((await call("PUT", `/v1/me/watchlist/${COLLECTIONS[0].slug}`)).status, 401);
    assert.equal((await call("GET", "/v1/me", { cookie: "terrastra_session=forged" })).status, 401);
  });
});
