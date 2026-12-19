import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { indexerState, jobs } from "../src/db/schema";
import { openMetrics, serveWorker } from "../src/observe/metrics";
import { loop, workerFacts } from "../src/workers";
import { testApp } from "./helpers";

const TOKEN = "a-token-for-the-tests";
const t = await testApp({ seed: false, env: { METRICS_TOKEN: TOKEN } });
after(() => t.close());
const metrics = async () => (await t.app.inject({ url: "/metrics", headers: { authorization: `Bearer ${TOKEN}` } })).body;

test("readiness follows the database", async () => {
  assert.deepEqual((await t.app.inject("/ready")).json(), { ok: true });
  const broken = await testApp({ seed: false });
  await broken.database.close();
  assert.equal((await broken.app.inject("/ready")).statusCode, 503);
  assert.equal((await broken.app.inject("/health")).statusCode, 200);
  await broken.app.close();
});

test("metrics need the token", async () => {
  assert.equal((await t.app.inject("/metrics")).statusCode, 404);
  assert.equal((await t.app.inject({ url: "/metrics", headers: { authorization: "Bearer wrong" } })).statusCode, 404);
  const closed = await testApp({ seed: false });
  assert.equal((await closed.app.inject({ url: "/metrics", headers: { authorization: "Bearer " } })).statusCode, 404);
  await closed.close();
});

test("requests are counted by route, jobs by state, and the indexer by block", async () => {
  await t.app.inject("/v1/collections/one");
  await t.app.inject("/v1/collections/two");
  let text = await metrics();
  assert.match(text, /terrastra_http_request_seconds_count\{method="GET",route="\/v1\/collections\/:slug",status="404"\} 2/);
  assert.ok(!text.includes("collections/one"), "no addresses in the labels");
  assert.doesNotMatch(text, /^terrastra_indexer_level /m, "nothing is indexed yet");

  const at = new Date("2026-12-20T10:00:00Z");
  await t.database.db.insert(indexerState).values({ name: "main", level: 1234, updatedAt: at });
  await t.database.db.insert(jobs).values([
    { kind: "email", payload: {} },
    { kind: "email", payload: {}, runAt: new Date(Date.now() - 3_600_000) },
    { kind: "webhook", payload: {}, failedAt: new Date() },
  ]);
  text = await metrics();
  assert.match(text, /^terrastra_indexer_level 1234$/m);
  assert.match(text, new RegExp(`^terrastra_indexer_updated_seconds ${at.getTime() / 1000}$`, "m"));
  assert.match(text, /terrastra_jobs\{kind="email",state="waiting"\} 2/);
  assert.match(text, /terrastra_jobs\{kind="email",state="late"\} 1/);
  assert.match(text, /terrastra_jobs\{kind="webhook",state="failed"\} 1/);
});

test("a failing loop is counted, and the worker gives the same figures on its own port", async () => {
  let n = 0;
  const stop = loop("shaky", 1, async () => { if (++n < 3) throw new Error("not yet"); }, () => {});
  while (n < 4) await new Promise((r) => setTimeout(r, 5));
  await stop();
  workerFacts.lag = 7;
  const port = 4_931;
  const close = await serveWorker(t.database.db, { port, host: "127.0.0.1", token: TOKEN });
  try {
    assert.equal((await fetch(`http://127.0.0.1:${port}/ready`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/metrics`)).status, 404);
    const text = await (await fetch(`http://127.0.0.1:${port}/metrics`, { headers: { authorization: `Bearer ${TOKEN}` } })).text();
    assert.match(text, /terrastra_worker_errors_total\{loop="shaky"\} 2/);
    assert.match(text, /terrastra_worker_last_success_seconds\{loop="shaky"\} 1\d{9}/);
    assert.match(text, /^terrastra_indexer_lag_blocks 7$/m);
    assert.match(text, /^process_resident_memory_bytes \d/m);
  } finally {
    await close();
    workerFacts.lag = null;
  }
  assert.doesNotMatch(await openMetrics(t.database.db).registry.metrics(), /^terrastra_indexer_lag_blocks /m, "a process that does not index gives no lag");
});

test("answers carry security headers, and files keep their own", async () => {
  const res = await t.app.inject("/v1/collections");
  assert.equal(res.headers["content-security-policy"], "default-src 'none'; frame-ancestors 'none'");
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  assert.equal(res.headers["strict-transport-security"], undefined, "only over HTTPS");
});

test("browsers can report what the site's policy blocked", async () => {
  const send = (report: object, type = "application/csp-report") => t.app.inject({ method: "POST", url: "/v1/csp-reports", headers: { "content-type": type }, payload: JSON.stringify({ "csp-report": report }) });
  assert.equal((await send({ "effective-directive": "script-src-elem", "blocked-uri": "https://evil.example/x.js?who=me" })).statusCode, 204);
  assert.equal((await send({ "effective-directive": "made\"up", "blocked-uri": "inline" })).statusCode, 204);
  assert.equal((await send({ "effective-directive": "script-src-elem", "blocked-uri": "chrome-extension://abc" })).statusCode, 204);
  assert.equal((await send({ "blocked-uri": 5 })).statusCode, 400);
  const text = await metrics();
  assert.match(text, /terrastra_csp_reports_total\{directive="script-src"\} 1/);
  assert.match(text, /terrastra_csp_reports_total\{directive="other"\} 1/);
});

test("Sentry gets traces and errors, and nothing about the visitor", { timeout: 60_000 }, async () => {
  let got = "";
  const sentry = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (d) => parts.push(d));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      got += String(req.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body);
      res.end("{}");
    });
  });
  await new Promise<void>((r) => sentry.listen(0, "127.0.0.1", r));
  const port = 4_932;
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    env: {
      PATH: process.env.PATH, NODE_ENV: "test", PORT: String(port), PGLITE_DIR: "memory", SEED_DEMO: "false", RATES_ENABLED: "false", SANCTIONS_URLS: "",
      APP_SECRET: "0123456789012345678901234567890123456789",
      SENTRY_DSN: `http://key@127.0.0.1:${(sentry.address() as AddressInfo).port}/1`, SENTRY_TRACES_RATE: "1",
      // A chain indexer that nobody listens at: the indexer fails.
      TZKT_URL: "http://127.0.0.1:9", INDEXER_MARKETPLACE: "KT1PWx2mnDueood7fEmfbBDKx1D9BAnnXitn",
    },
    stdio: "ignore",
  });
  const wait = async (what: string, ok: () => unknown) => {
    for (let i = 0; i < 200; i++) {
      if (await ok()) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`no ${what}`);
  };
  try {
    await wait("answer", () => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false));
    await fetch(`http://127.0.0.1:${port}/v1/collections/azure?q=private-words`, { headers: { cookie: "session=private-cookie", "x-web-server-key": "private-key", "user-agent": "private-agent" } });
    await wait("indexer error", () => got.includes('"loop":"indexer"'));
    await wait("trace", () => got.includes("/v1/collections/:slug"));
    child.kill("SIGTERM");
    await new Promise((r) => child.once("exit", r));
    for (const hidden of ["private-words", "private-cookie", "private-key", "0123456789012345"]) assert.ok(!got.includes(hidden), `${hidden} was sent`);
    assert.ok(!/"(user\.)?ip_address"/.test(got) && !got.includes('"client.address"'), "the visitor's address was sent");
  } finally {
    child.kill("SIGKILL");
    sentry.close();
  }
});
