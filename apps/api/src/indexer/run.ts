// Follow the chain and run the background jobs, apart from the API. Needs
// DATABASE_URL: the embedded database can only be opened by the API, which
// then runs the indexer itself.

import { loadConfig } from "../config";
import { openDatabase } from "../db/client";
import { serveWorker } from "../observe/metrics";
import { flushReports } from "../observe/sentry";
import { ensureStudios, startWorkers } from "../workers";

const config = loadConfig();
if (!config.DATABASE_URL) {
  console.error("Set DATABASE_URL to run the indexer on its own. Without it, the API (npm run dev:api) already runs the indexer.");
  process.exit(1);
}
const database = await openDatabase({ url: config.DATABASE_URL });
await database.migrate();
await ensureStudios(database.db, config);
const log = (msg: string) => console.log(`[indexer ${new Date().toISOString()}] ${msg}`);
log(`following ${config.tzktUrl}${config.INDEXER_MARKETPLACE ? `, marketplace ${config.INDEXER_MARKETPLACE}` : ""}`);
const stopWorkers = startWorkers(database.db, config, log);
const stopServer = config.WORKER_PORT ? await serveWorker(database.db, { port: config.WORKER_PORT, host: config.HOST, token: config.METRICS_TOKEN }) : async () => {};

const stop = async () => {
  await stopServer();
  await stopWorkers();
  await database.close();
  await flushReports();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
