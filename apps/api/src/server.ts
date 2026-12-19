import { buildApp } from "./app";
import { loadConfig } from "./config";
import { openDatabase } from "./db/client";
import { startRates } from "./rates";
import { isEmpty, seedDemo } from "./db/seed";
import { ensureStudios, startIndexer } from "./workers";

const config = loadConfig();
const database = await openDatabase({ url: config.DATABASE_URL, pgliteDir: config.PGLITE_DIR });
await database.migrate();
if (config.SEED_DEMO && (await isEmpty(database.db))) await seedDemo(database.db);

await ensureStudios(database.db, config);

const app = await buildApp({ config, database });
const stopRates = config.RATES_ENABLED ? startRates(database.db, app.log) : () => {};
const stopIndexer = config.EMBED_WORKERS ? startIndexer(database.db, config, (msg) => app.log.info(msg)) : async () => {};
const shutdown = async () => {
  stopRates();
  await stopIndexer();
  await app.close();
  await database.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: config.PORT, host: config.HOST });
