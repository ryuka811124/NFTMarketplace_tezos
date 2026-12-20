import { buildApp } from "./app";
import { loadConfig } from "./config";
import { openDatabase } from "./db/client";
import { openBlobs } from "./media/blobs";
import { openPinner } from "./media/pin";
import { openMail } from "./notify/channels";
import { openSecrets } from "./secret";
import { openGuard } from "./permits";
import { openMetrics } from "./observe/metrics";
import { flushReports } from "./observe/sentry";
import { startRates } from "./rates";
import { isEmpty, seedDemo } from "./db/seed";
import { ensureStudios, startWorkers } from "./workers";

const config = loadConfig();
const database = await openDatabase({ url: config.DATABASE_URL, pgliteDir: config.PGLITE_DIR });
await database.migrate();
if (config.SEED_DEMO && (await isEmpty(database.db))) await seedDemo(database.db);

await ensureStudios(database.db, config);

const blobs = openBlobs(config);
const pinner = openPinner(config);
const secrets = openSecrets(config);
const app = await buildApp({ config, database, blobs, pinner, secrets, mail: openMail(config), metrics: openMetrics(database.db).withProcess(), guard: await openGuard(config) });
const stopRates = config.RATES_ENABLED ? startRates(database.db, app.log) : () => {};
const stopWorkers = config.EMBED_WORKERS ? startWorkers(database.db, config, (msg) => app.log.info(msg)) : async () => {};
const shutdown = async () => {
  stopRates();
  await stopWorkers();
  await app.close();
  await database.close();
  await flushReports();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: config.PORT, host: config.HOST });
