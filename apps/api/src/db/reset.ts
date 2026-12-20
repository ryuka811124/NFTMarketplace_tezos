// Deletes the embedded development database (stop the API first). Never touches a PostgreSQL server.

import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig } from "../config";

const { DATABASE_URL, PGLITE_DIR } = loadConfig();
if (DATABASE_URL) {
  console.error("DATABASE_URL is set. This command only resets the embedded database; reset PostgreSQL yourself.");
  process.exit(1);
}
const dir = resolve(PGLITE_DIR);
if (PGLITE_DIR === "memory" || !existsSync(dir)) {
  console.log("Nothing to delete.");
} else if (!existsSync(join(dir, "PG_VERSION"))) {
  console.error(`${dir} does not look like a database, so it was left alone.`);
  process.exit(1);
} else {
  rmSync(dir, { recursive: true });
  console.log(`Deleted ${dir}. The next start creates and fills a new one.`);
}
