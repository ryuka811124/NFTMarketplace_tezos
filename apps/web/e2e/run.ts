// End-to-end tests: the built site and the API in a real Chrome, with a test
// wallet and a stand-in Tezos node. Nothing leaves this machine except the
// demo photos.
//
//   npm run test:e2e -w @terrastra/web            build, then test
//   npm run test:e2e -w @terrastra/web -- --no-build   reuse the last build
//   --only=<text>      tests with this in their name;  --shots=<folder>   keep a picture of each
//
// Needs the compiled contracts (python contracts/build.py all) and Chrome
// (CHROME_PATH, or /usr/bin/google-chrome).

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemorySigner } from "@taquito/signer";
import { chromium } from "playwright-core";
import { CONTRACTS, GUARD_KEY, HOME, ON_CHAIN, TEST_KEY } from "./fixture";
import { startRpc } from "./rpc";
import { tests } from "./tests";

const WEB = join(__dirname, "..");
const API = join(WEB, "../api");
const PORT = { web: 3021, api: 4021, rpc: 4022 };
const base = `http://localhost:${PORT.web}`;
const api = `http://localhost:${PORT.api}`;
const env = {
  ...process.env,
  E2E_WALLET: "1",
  NEXT_PUBLIC_API_URL: api,
  NEXT_PUBLIC_TEZOS_RPC: `http://localhost:${PORT.rpc}`,
  NEXT_PUBLIC_TEZOS_NETWORK: "shadownet",
  NEXT_TELEMETRY_DISABLED: "1",
};

const children: ChildProcess[] = [];
const start = (cmd: string, args: string[], cwd: string, extra: Record<string, string> = {}) => {
  const child = spawn(cmd, args, { cwd, env: { ...env, ...extra }, stdio: process.env.E2E_LOG ? "inherit" : "ignore", detached: true });
  children.push(child);
};
const once = (cmd: string, args: string[], cwd: string) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed\n${r.stdout}\n${r.stderr}`.slice(-4000));
};
async function up(url: string) {
  for (let i = 0; i < 60; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${url} did not start`);
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "terrastra-e2e-"));
  let failed = 0;
  const node = startRpc(PORT.rpc);
  let browser;
  try {
    const wallet = await new InMemorySigner(TEST_KEY).publicKeyHash();
    once("npx", ["tsx", "test/e2e-database.ts", join(work, "db"), JSON.stringify({ contracts: CONTRACTS, slug: ON_CHAIN, home: HOME, wallet, guard: await new InMemorySigner(GUARD_KEY).publicKey() })], API);
    if (!process.argv.includes("--no-build") || !existsSync(join(WEB, ".next-e2e"))) once("npx", ["next", "build"], WEB);
    start("npx", ["tsx", "src/server.ts"], API, {
      PORT: String(PORT.api),
      HOST: "127.0.0.1",
      DATABASE_URL: "",
      PGLITE_DIR: join(work, "db"),
      CORS_ORIGINS: base,
      AUTH_DOMAIN: `localhost:${PORT.web}`,
      MEDIA_DIR: join(work, "media"),
      IPFS_API_URL: `http://localhost:${PORT.rpc}`,
      // The workers run, so notifications are real; the indexer has no chain to read.
      EMBED_WORKERS: "true",
      TZKT_URL: `http://localhost:${PORT.rpc}/tzkt`,
      INDEXER_POLL_MS: "3600000",
      RATES_ENABLED: "false",
      SANCTIONS_URLS: "",
      // The tests are many visitors with one address.
      RATE_LIMIT: "10000",
      ADMIN_ADDRESSES: wallet,
      DROP_GUARD_KEY: GUARD_KEY,
      TEZOS_NETWORK: "shadownet",
      INDEXER_MARKETPLACE: CONTRACTS.market,
      STUDIO_CONTRACT: CONTRACTS.studio,
      GAME_STUDIO_CONTRACT: CONTRACTS.game,
      DROPS_CONTRACT: CONTRACTS.drops,
      REGISTRY_CONTRACT: CONTRACTS.registry,
      RENT_CONTRACT: CONTRACTS.rent,
    });
    await up(`${api}/health`);
    start("npx", ["next", "start", "-p", String(PORT.web)], WEB);
    await up(`${base}/create`);

    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: true });
    const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
    const shots = process.argv.find((a) => a.startsWith("--shots="))?.slice(8);
    for (const [name, test] of Object.entries(tests)) {
      if (only && !name.includes(only)) continue;
      const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      // Nothing the site does itself may run into its own security policy.
      page.on("console", (m) => void (m.text().includes("Content Security Policy") && errors.push(m.text())));
      try {
        await test({ page, errors, base, api, wallet, ipfs: node.files, snap: async (n) => void (shots && (await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {}), await page.screenshot({ path: join(shots, `${n}.png`), fullPage: true }))) });
        if (errors.length) throw new Error(`page errors: ${errors.join("; ").slice(0, 500)}`);
        if (shots) await page.screenshot({ path: join(shots, `${name.replace(/\W+/g, "-")}.png`), fullPage: true });
        console.log(`ok   ${name}`);
      } catch (err) {
        failed++;
        const shot = join(tmpdir(), `terrastra-e2e-${failed}.png`);
        await page.screenshot({ path: shot }).catch(() => {});
        console.log(`FAIL ${name}\n     ${(err as Error).message.slice(0, 900)}\n     screenshot: ${shot}`);
      }
      await context.close();
    }
  } finally {
    await browser?.close();
    node.stop();
    for (const c of children) if (c.pid) try { process.kill(-c.pid); } catch { /* already gone */ }
    await new Promise((r) => setTimeout(r, 1000));
    rmSync(work, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
