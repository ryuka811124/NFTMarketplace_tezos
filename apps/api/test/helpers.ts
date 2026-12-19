import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { InMemorySigner } from "@taquito/signer";
import { b58Encode, PrefixV2 } from "@taquito/utils";
import { micheline } from "@terrastra/shared";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/client";
import { seedDemo } from "../src/db/seed";
import { diskBlobs } from "../src/media/blobs";
import type { Mail } from "../src/notify/channels";
import { openSecrets } from "../src/secret";
import { openPinner, type Pinner } from "../src/media/pin";

/** A fresh API on an in-memory database, seeded with the demo catalogue. */
export async function testApp({ seed = true, pinner, env = {} }: { seed?: boolean; pinner?: Pinner; env?: Record<string, string> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "terrastra-test-"));
  const config = loadConfig({ NODE_ENV: "test", PGLITE_DIR: "memory", SEED_DEMO: "false", MEDIA_DIR: dir, ...env });
  const database = await openDatabase({ pgliteDir: "memory" });
  await database.migrate();
  if (seed) await seedDemo(database.db);
  const blobs = diskBlobs(dir);
  const secrets = openSecrets(config);
  const sentMail: Mail[] = [];
  const app = await buildApp({ config, database, blobs, pinner: pinner ?? openPinner(config), secrets, mail: async (m) => void sentMail.push(m) });
  return {
    app,
    database,
    blobs,
    config,
    secrets,
    sentMail,
    async close() {
      await app.close();
      await database.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Sign in with a throwaway key. The same number gives the same wallet. */
export async function signIn(app: FastifyInstance, n = 1) {
  const signer = new InMemorySigner(b58Encode(new Uint8Array(32).fill(n), PrefixV2.Ed25519Seed));
  const [address, publicKey] = [await signer.publicKeyHash(), await signer.publicKey()];
  const { nonce, message } = (await app.inject({ method: "POST", url: "/v1/auth/nonce", payload: { address } })).json();
  const signature = (await signer.sign(micheline(message))).prefixSig;
  const res = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { address, nonce, publicKey, signature } });
  if (res.statusCode !== 200) throw new Error(res.body);
  return { address, signer, cookies: { [res.cookies[0].name]: res.cookies[0].value } };
}
