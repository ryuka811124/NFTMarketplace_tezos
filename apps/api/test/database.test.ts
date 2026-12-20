import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { openDatabase, rowsOf } from "../src/db/client";
import { testDatabase } from "./helpers";

// PGlite is opened by one process only, so this needs a real server.
test("several processes can migrate a new PostgreSQL database at once, and outlive lost connections", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const first = await testDatabase();
  const others = await Promise.all([1, 2, 3].map(() => openDatabase({ url: first.url })));
  const all = [first, ...others];
  try {
    await Promise.all(all.map((d) => d.migrate()));
    for (const d of all) await d.db.execute(sql`select count(*) from collections`);
    // What a restart of the server does to connections that are idle.
    await first.db.execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`);
    await new Promise((r) => setTimeout(r, 200));
    for (const d of all) assert.equal(rowsOf<{ n: number }>(await d.db.execute(sql`select 1 as n`))[0].n, 1);
  } finally {
    for (const d of others) await d.close();
    await first.close();
  }
});
