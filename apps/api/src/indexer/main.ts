// `npm run indexer`: index final blocks, refresh stats, wait, repeat.

import { loadConfig } from "../config";
import { openDatabase } from "../db/client";
import { indexOnce, refreshStats } from "./indexer";
import { tzktClient } from "./tzkt";

const config = loadConfig();
const database = await openDatabase({ url: config.DATABASE_URL, pgliteDir: config.PGLITE_DIR });
await database.migrate();
const tzkt = tzktClient(config.tzktUrl);
const log = (msg: string) => console.log(`[indexer ${new Date().toISOString()}] ${msg}`);

let stopping = false;
const stop = () => (stopping = true);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

log(`following ${config.tzktUrl}${config.INDEXER_MARKETPLACE ? `, marketplace ${config.INDEXER_MARKETPLACE}` : ""}`);
while (!stopping) {
  try {
    const level = await indexOnce(database.db, tzkt, {
      marketplace: config.INDEXER_MARKETPLACE,
      startLevel: config.INDEXER_START_LEVEL,
      log,
    });
    if (level == null) log("no indexed collections or marketplace configured yet");
    await refreshStats(database.db);
  } catch (err) {
    log(`error: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Blocks arrive every 6 seconds; poll a little slower than that.
  for (let waited = 0; waited < config.INDEXER_POLL_MS && !stopping; waited += 500) await new Promise((r) => setTimeout(r, 500));
}
await database.close();
