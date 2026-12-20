// Replaces APP_SECRET. Stop the API and the worker first; docs/RUNBOOK.md has the steps.
//
//   OLD_APP_SECRET=... APP_SECRET=<the new one> npm run secrets:rotate -w @terrastra/api

import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/client";
import { openBlobs } from "../src/media/blobs";
import { rotateSecrets } from "../src/rotate";
import { secretsFrom } from "../src/secret";

const config = loadConfig();
const old = process.env.OLD_APP_SECRET;
if (!old || !config.APP_SECRET || old === config.APP_SECRET) {
  console.error("Set OLD_APP_SECRET to the secret in use and APP_SECRET to a new one (openssl rand -base64 32).");
  process.exit(1);
}
const database = await openDatabase({ url: config.DATABASE_URL, pgliteDir: config.PGLITE_DIR });
const r = await rotateSecrets(database.db, openBlobs(config), secretsFrom(old), secretsFrom(config.APP_SECRET));
await database.close();
console.log(`${r.done} encrypted again, ${r.already} already done`);
if (r.lost.length) {
  console.error(`could not be opened with either secret: ${r.lost.join(", ")}`);
  process.exit(1);
}
