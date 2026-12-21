import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import WebSocket from "ws";
import { activity, collections, contacts, drops, holdings, jobs, listings, notifications, offers, rentDistributions, rentShares, tokens, webhooks } from "../src/db/schema";
import { enqueue, GiveUp, runJobs } from "../src/jobs";
import { handleTelegram, isPrivate, jobHandlers, postOut } from "../src/notify/channels";
import { checkAlerts, processFeed } from "../src/notify/feed";
import { secretsFrom } from "../src/secret";
import { signIn, testApp } from "./helpers";

type Ctx = Awaited<ReturnType<typeof testApp>>;
type Who = Awaited<ReturnType<typeof signIn>>;

describe("jobs", () => {
  let t: Ctx;
  before(async () => (t = await testApp({ seed: false })));
  after(() => t.close());

  test("a job runs once, is tried again after a failure, and is given up in the end", async () => {
    const { db } = t.database;
    const ran: number[] = [];
    await enqueue(db, [{ kind: "email", payload: { n: 1 }, key: "a" }, { kind: "email", payload: { n: 1 }, key: "a" }, { kind: "email", payload: { n: 2 } }]);
    await enqueue(db, [{ kind: "push", payload: {} }]);
    const handlers = {
      email: async ({ n }: { n: number }) => {
        ran.push(n);
        if (n === 2) throw new Error("server down");
      },
    };
    let now = new Date(Date.now() + 1000); // a little ahead: the database's clock is finer than ours
    assert.equal(await runJobs(db, handlers, 20, now), 2, "the duplicate and the job without a handler stay out");
    assert.equal(await runJobs(db, handlers, 20, now), 0, "not before its time");
    for (let i = 0; i < 10; i++) {
      now = new Date(now.getTime() + 3 * 3_600_000);
      await runJobs(db, handlers, 20, now);
    }
    assert.equal(ran.filter((n) => n === 2).length, 8);
    const left = await db.select().from(jobs).where(eq(jobs.kind, "email"));
    assert.equal(left.length, 1);
    assert.ok(left[0].failedAt);
    assert.equal(left[0].lastError, "server down");
  });

  test("two workers never take the same job, and a job is not lost with its worker", async () => {
    const { db } = t.database;
    await db.delete(jobs);
    await enqueue(db, Array.from({ length: 30 }, (_, n) => ({ kind: "email" as const, payload: { n } })));
    const seen: number[] = [];
    const handlers = { email: async ({ n }: { n: number }) => void seen.push(n) };
    await Promise.all([runJobs(db, handlers, 20), runJobs(db, handlers, 20)]);
    assert.equal(seen.length, new Set(seen).size);
    assert.equal(seen.length, 30);
    await enqueue(db, [{ kind: "email", payload: { n: 99 } }]);
    await db.update(jobs).set({ lockedUntil: new Date(Date.now() - 1000), attempts: 1 }); // taken by a worker that died
    await runJobs(db, handlers);
    assert.equal(seen.at(-1), 99);
    await enqueue(db, [{ kind: "email", payload: {} }]);
    await runJobs(db, { email: async () => { throw new GiveUp("gone"); } });
    assert.ok((await db.select().from(jobs))[0].failedAt, "no second try when it is useless");
  });

  test("a job queued just now is taken by the next run", async () => {
    const { db } = t.database;
    await db.delete(jobs);
    let missed = 0;
    for (let i = 0; i < 200; i++) {
      await enqueue(db, [{ kind: "email", payload: {} }]);
      if ((await runJobs(db, { email: async () => {} })) !== 1) missed++;
    }
    assert.equal(missed, 0);
  });
});

test("sealed data opens only with the same secret and purpose, unchanged", () => {
  const s = secretsFrom("x".repeat(32));
  const box = s.seal("webhooks", Buffer.from("hello"));
  assert.equal(s.open("webhooks", box).toString(), "hello");
  assert.throws(() => s.open("documents", box));
  assert.throws(() => secretsFrom("y".repeat(32)).open("webhooks", box));
  box[box.length - 1] ^= 1;
  assert.throws(() => s.open("webhooks", box));
  assert.ok(s.verify("unsubscribe", "tz1", s.sign("unsubscribe", "tz1")));
  assert.ok(!s.verify("document-links", "tz1", s.sign("unsubscribe", "tz1")));
  assert.throws(() => secretsFrom("short"));
});

describe("notifications", () => {
  let t: Ctx;
  let alice: Who, bob: Who, carol: Who;
  let slug: string, contract: string;
  let receiver: Server, hookUrl: string;
  const received: { headers: Record<string, unknown>; body: string }[] = [];
  let answer = 200;

  const call = async (who: Who | null, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, headers: Record<string, string> = {}) => {
    const res = await t.app.inject({ method, url, payload, cookies: who?.cookies, headers });
    return { status: res.statusCode, body: res.body ? res.json() : null, headers: res.headers };
  };
  const inbox = async (who: Who) => (await call(who, "GET", "/v1/me/notifications")).body.notifications as { title: string; body: string; href: string; topic: string }[];
  const happen = (kind: "sale" | "list" | "offer" | "transfer", from: string, to: string, price: number | null, tokenId = 1) =>
    t.database.db.insert(activity).values({ opHash: "op", level: 5, ts: new Date(), kind, contract, tokenId, fromAddr: from, toAddr: to, priceMutez: price }).returning();
  const drain = () => runJobs(t.database.db, jobHandlers(t.database.db, t.config, t.secrets, async (m) => void t.sentMail.push(m)), 100, new Date(Date.now() + 1000));

  before(async () => {
    receiver = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      received.push({ headers: req.headers, body });
      res.writeHead(answer).end();
    }).listen(0, "127.0.0.1");
    await new Promise((r) => receiver.once("listening", r));
    hookUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
    t = await testApp({ env: { SMTP_URL: "smtp://unused", WEBHOOKS_ALLOW_PRIVATE: "true", API_KEY_DAILY_QUOTA: "3", TELEGRAM_BOT_TOKEN: "x", TELEGRAM_BOT_NAME: "terrastra_bot" } });
    [alice, bob, carol] = [await signIn(t.app, 1), await signIn(t.app, 2), await signIn(t.app, 3)];
    const [c] = await t.database.db.select().from(collections).where(eq(collections.slug, "glass-bodies"));
    ({ slug, contract } = c);
    await t.database.db.delete(holdings).where(and(eq(holdings.contract, contract), eq(holdings.tokenId, 1)));
    await t.database.db.insert(holdings).values({ contract, tokenId: 1, owner: alice.address, amount: 1 });
    await processFeed(t.database.db); // the past is not news
  });
  after(async () => {
    receiver.close();
    await t.close();
  });

  test("nobody is told about what happened before the first run", async () => {
    assert.equal((await t.database.db.select().from(notifications)).length, 0);
  });

  test("offers, being outbid, sales and transfers reach the right people, once", async () => {
    const { db } = t.database;
    await db.insert(offers).values({ marketplace: "m", id: 1, kind: "item", contract, tokenId: 1, bidder: bob.address, priceMutez: 2_000_000 });
    await happen("offer", bob.address, "", 2_000_000);
    await db.insert(offers).values({ marketplace: "m", id: 2, kind: "item", contract, tokenId: 1, bidder: carol.address, priceMutez: 3_500_000 });
    await happen("offer", carol.address, "", 3_500_000);
    await happen("sale", alice.address, carol.address, 3_500_000);
    await processFeed(db);
    await processFeed(db);
    assert.deepEqual((await inbox(alice)).map((n) => n.title.replace(/ (on|sold) .*/, " $1")), ["You sold", "New offer on", "New offer on"]);
    assert.match((await inbox(bob))[0].title, /^Your offer on .+ was topped$/);
    assert.equal((await inbox(bob))[0].body, "Someone offered 3.5 tez.");
    assert.match((await inbox(carol))[0].title, /is yours$/);
    assert.equal((await inbox(carol))[0].href, `/item/${slug}/1`);
    assert.equal((await call(null, "GET", "/v1/me/notifications")).status, 401);
    const read = await call(alice, "POST", "/v1/me/notifications/read", {});
    assert.equal(read.body.unread, 0);
    assert.equal((await call(bob, "GET", "/v1/me/notifications")).body.unread, 1, "others keep theirs");
  });

  test("email is used only after its link was opened, and can be stopped from the email", async () => {
    assert.equal((await call(bob, "PUT", "/v1/me/email", { email: "bob@example.com" })).status, 200);
    const code = t.sentMail.at(-1)!.text.match(/verify=(\w+)/)![1];
    await happen("transfer", alice.address, bob.address, null);
    await processFeed(t.database.db);
    await drain();
    assert.equal(t.sentMail.length, 1, "not confirmed yet");

    assert.equal((await call(null, "POST", "/v1/email/verify", { code })).status, 200);
    assert.equal((await call(null, "POST", "/v1/email/verify", { code })).status, 410, "works once");
    await happen("transfer", alice.address, bob.address, null);
    await processFeed(t.database.db);
    await drain();
    const mail = t.sentMail.at(-1)!;
    assert.equal(mail.to, "bob@example.com");
    assert.match(mail.subject, /^You received/);

    await call(bob, "PUT", "/v1/me/channels", { muted: ["sales"] });
    await happen("transfer", alice.address, bob.address, null);
    await processFeed(t.database.db);
    await drain();
    assert.equal(t.sentMail.length, 2, "muted topics stay on the site");
    assert.equal((await inbox(bob)).filter((n) => n.title.startsWith("You received")).length, 3);

    const stop = new URL(mail.headers!["List-Unsubscribe"].slice(1, -1));
    const forged = await call(null, "POST", `/v1/email/unsubscribe?address=${alice.address}&token=${stop.searchParams.get("token")}`);
    assert.equal(forged.status, 400);
    const res = await t.app.inject({ method: "POST", url: `${stop.pathname}${stop.search}`, payload: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal((await call(bob, "GET", "/v1/me/channels")).body.email, null);
  });

  test("a Telegram chat is joined with a one-time code", async () => {
    const { body } = await call(carol, "POST", "/v1/me/telegram");
    assert.match(body.url, /^https:\/\/t\.me\/terrastra_bot\?start=/);
    const code = new URL(body.url).searchParams.get("start")!;
    const say = (text: string) => handleTelegram(t.database.db, { update_id: 1, message: { chat: { id: 42, type: "private" }, text } });
    assert.match((await say("/start 0123456789abcdef0123"))!.reply, /expired/);
    assert.match((await say(`/start ${code}`))!.reply, /^Connected/);
    assert.match((await say(`/start ${code}`))!.reply, /expired/);
    assert.equal((await call(carol, "GET", "/v1/me/channels")).body.telegram, true);
    await say("/stop");
    assert.equal((await t.database.db.select().from(contacts).where(eq(contacts.address, carol.address)))[0].telegramChat, null);
  });

  test("push subscriptions may only point to a browser's push service", async () => {
    const keys = { p256dh: "k", auth: "a" };
    for (const endpoint of ["https://evil.example/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://127.0.0.1/x"]) {
      assert.equal((await call(alice, "POST", "/v1/me/push", { endpoint, keys })).status, 400, endpoint);
    }
    for (const endpoint of ["https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://db5p.notify.windows.com/w/?token=x"]) {
      assert.equal((await call(alice, "POST", "/v1/me/push", { endpoint, keys })).status, 200, endpoint);
    }
  });

  test("price alerts and drop reminders speak once", async () => {
    const { db } = t.database;
    const [cheapest] = await db.select().from(listings).where(and(eq(listings.contract, contract), eq(listings.status, "active"))).orderBy(listings.priceMutez).limit(1);
    const floor = cheapest.priceMutez / 1e6;
    const [drop] = await db.select().from(drops).limit(1);
    await db.update(drops).set({ startsAt: new Date(Date.now() + 10 * 60_000) }).where(eq(drops.slug, drop.slug));
    const add = (b: object) => call(alice, "POST", "/v1/me/alerts", b);
    assert.equal((await add({ kind: "floor_below", slug, price: floor / 2 })).status, 201);
    assert.equal((await add({ kind: "price_below", slug, tokenId: cheapest.tokenId, price: floor })).status, 201);
    assert.equal((await add({ kind: "drop", slug: drop.slug })).status, 201);
    assert.equal((await add({ kind: "floor_below", slug: "nope", price: 1 })).status, 404);
    assert.equal((await add({ kind: "floor_below", slug })).status, 400);
    assert.equal(await checkAlerts(db), 2);
    assert.equal(await checkAlerts(db), 0);
    await add({ kind: "floor_below", slug, price: floor * 2 }); // replaces the first
    const list = (await call(alice, "GET", "/v1/me/alerts")).body.alerts;
    assert.equal(list.length, 3);
    assert.equal(await checkAlerts(db), 1);
    const titles = (await inbox(alice)).slice(0, 3).map((n) => n.title);
    assert.ok(titles.some((x) => /starts in 10 min/.test(x)), titles.join());
    assert.ok(titles.some((x) => /floor is/.test(x)), titles.join());
    assert.equal((await call(bob, "DELETE", `/v1/me/alerts/${list[0].id}`)).status, 200);
    assert.equal((await call(alice, "GET", "/v1/me/alerts")).body.alerts.length, 3, "only your own");
  });

  test("holders hear when rent is ready", async () => {
    const { db } = t.database;
    await db.insert(rentDistributions).values({ rentContract: "KT1rent", id: 7, contract, tokenId: 1, period: "Q4 2026", snapshotLevel: 1, totalMutez: 9_000_000, deadline: new Date(Date.now() + 1e9), openedAt: new Date(), opHash: "o", status: "final" });
    await db.insert(rentShares).values([{ rentContract: "KT1rent", distributionId: 7, holder: carol.address, amountMutez: 4_250_000 }, { rentContract: "KT1rent", distributionId: 7, holder: bob.address, amountMutez: 1, claimedAt: new Date() }]);
    assert.equal(await checkAlerts(db), 1);
    assert.equal(await checkAlerts(db), 0);
    assert.match((await inbox(carol))[0].title, /^Rent from .+: 4\.25 tez$/);
  });

  test("webhooks are signed, filtered, retried and switched off when they keep failing", async () => {
    const { db } = t.database;
    const made = await call(alice, "POST", "/v1/me/webhooks", { url: hookUrl, events: ["sale"], slug });
    assert.equal(made.status, 201);
    const { id, secret } = made.body;
    assert.ok(!JSON.stringify((await call(alice, "GET", "/v1/me/webhooks")).body).includes(secret));
    assert.ok(!(await db.select().from(webhooks))[0].secret.includes(secret.slice(6)));

    await happen("list", alice.address, "", 1);
    await happen("sale", alice.address, bob.address, 5_000_000, 2);
    await processFeed(db);
    await drain();
    assert.equal(received.length, 1);
    const { headers, body } = received[0];
    const [, at, v1] = String(headers["x-terrastra-signature"]).match(/^t=(\d+),v1=(\w+)$/)!;
    assert.equal(v1, createHmac("sha256", secret).update(`${at}.${body}`).digest("hex"));
    const event = JSON.parse(body);
    assert.equal(event.type, "sale");
    assert.deepEqual([event.data.collection, event.data.tokenId, event.data.priceMutez], [slug, 2, 5_000_000]);

    answer = 500;
    await db.update(webhooks).set({ failures: 18 });
    for (let i = 0; i < 2; i++) {
      await happen("sale", alice.address, bob.address, 1, 2);
      await processFeed(db);
      await drain();
    }
    let [hook] = (await call(alice, "GET", "/v1/me/webhooks")).body.webhooks;
    assert.equal(hook.active, false);
    assert.equal(hook.lastStatus, "500");
    answer = 200;
    assert.equal((await call(bob, "POST", `/v1/me/webhooks/${id}/test`)).status, 404);
    assert.equal((await call(alice, "POST", `/v1/me/webhooks/${id}/test`)).status, 202);
    await drain();
    [hook] = (await call(alice, "GET", "/v1/me/webhooks")).body.webhooks;
    assert.deepEqual([hook.active, hook.failures, hook.lastStatus], [true, 0, "200"]);
    assert.equal(JSON.parse(received.at(-1)!.body).type, "ping");
  });

  test("webhooks cannot reach private networks", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.0.1", "172.20.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::a00:1"]) assert.ok(isPrivate(ip), ip);
    for (const ip of ["1.1.1.1", "93.184.216.34", "2606:4700::1111"]) assert.ok(!isPrivate(ip), ip);
    await assert.rejects(postOut("https://localhost/x", "{}", {}), /private network/);
    await assert.rejects(postOut("https://127.0.0.1/x", "{}", {}), /private/);
    await assert.rejects(postOut("https://[::1]/x", "{}", {}), /private/);
    await assert.rejects(postOut("http://example.com/x", "{}", {}), /https/);
  });

  test("partner keys identify the caller, count against a quota and can be revoked", async () => {
    const { body } = await call(alice, "POST", "/v1/me/api-keys", { name: "Arena" });
    assert.match(body.key, /^tsk_/);
    const use = () => call(null, "GET", "/v1/drops", undefined, { "x-api-key": body.key });
    const first = await use();
    assert.deepEqual([first.status, first.headers["x-quota-remaining"]], [200, 2].map(String).map((v, i) => (i ? v : 200)));
    await use();
    await use();
    assert.equal((await use()).status, 429);
    const [k] = (await call(alice, "GET", "/v1/me/api-keys")).body.keys;
    assert.equal(k.usedToday, 4);
    assert.ok(!JSON.stringify(k).includes(body.key));
    await call(bob, "DELETE", `/v1/me/api-keys/${body.id}`);
    assert.equal((await use()).status, 429, "only the owner can revoke");
    await call(alice, "DELETE", `/v1/me/api-keys/${body.id}`);
    assert.equal((await use()).status, 401);
    assert.equal((await call(null, "GET", "/v1/drops", undefined, { "x-api-key": "guess" })).status, 401);
  });

  test("the stream sends matching activity, and notifications only to their owner", async () => {
    await t.app.listen({ port: 0, host: "127.0.0.1" });
    const base = `ws://127.0.0.1:${(t.app.server.address() as AddressInfo).port}/v1/stream`;
    const cookie = Object.entries(bob.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
    const open = async (query: string, headers: Record<string, string> = {}) => {
      const ws = new WebSocket(base + query, { headers });
      const got: { type: string; activity?: { kind: string; slug: string }; title?: string }[] = [];
      ws.on("message", (d) => got.push(JSON.parse(String(d))));
      await new Promise((r) => ws.once("message", r));
      return { ws, got };
    };
    const sales = await open(`?kind=sale&collection=${slug}`);
    const owner = await open("", { cookie, origin: "http://localhost:3000" });
    const foreign = await open("", { cookie, origin: "https://evil.example" });
    const other = await open("?collection=azure-cove");
    await happen("list", alice.address, "", 1, 2);
    await happen("transfer", alice.address, bob.address, null, 2);
    await happen("sale", alice.address, carol.address, 5, 2);
    await processFeed(t.database.db);
    await new Promise((r) => setTimeout(r, 3_500));
    assert.deepEqual(sales.got.filter((m) => m.type === "activity").map((m) => m.activity!.kind), ["sale"]);
    assert.deepEqual(owner.got.filter((m) => m.type === "activity").map((m) => m.activity!.kind), ["list", "transfer", "sale"]);
    assert.equal(owner.got.filter((m) => m.type === "notification").length, 1);
    assert.equal(foreign.got.filter((m) => m.type === "notification").length, 0, "another site cannot use the session");
    assert.equal(other.got.filter((m) => m.type === "activity").length, 0);
    for (const x of [sales, owner, foreign, other]) x.ws.close();
  });
});
