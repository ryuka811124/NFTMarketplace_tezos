import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/client";
import { seedDemo } from "../src/db/seed";

/** A fresh API on an in-memory database, seeded with the demo catalogue. */
export async function testApp({ seed = true } = {}) {
  const config = loadConfig({ NODE_ENV: "test", PGLITE_DIR: "memory", SEED_DEMO: "false" });
  const database = await openDatabase({ pgliteDir: "memory" });
  await database.migrate();
  if (seed) await seedDemo(database.db);
  const app = await buildApp({ config, database });
  return {
    app,
    database,
    async close() {
      await app.close();
      await database.close();
    },
  };
}
