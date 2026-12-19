// `npm run indexer`: follow the chain in a process of its own. Needs
// DATABASE_URL: the embedded database can only be opened by the API, which
// then runs the indexer itself.

import { loadConfig } from "../config";
import { openDatabase } from "../db/client";
import { ensureStudios, startIndexer } from "../workers";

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
const stopIndexer = startIndexer(database.db, config, log);

const stop = async () => {
  await stopIndexer();
  await database.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
