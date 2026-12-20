import assert from "node:assert/strict";
import { test } from "node:test";
import { openDatabase, rowsOf } from "../src/db/client";
import { seedDemo } from "../src/db/seed";
import { sql } from "drizzle-orm";

test("the latest sale or transfer of every seeded item went to its owner", async () => {
  const database = await openDatabase({ pgliteDir: "memory" });
  await database.migrate();
  await seedDemo(database.db);
  const wrong = rowsOf(
    await database.db.execute(sql`
      SELECT x.contract, x.token_id FROM (
        SELECT DISTINCT ON (contract, token_id) contract, token_id, to_addr FROM activity
        WHERE kind IN ('sale', 'transfer') ORDER BY contract, token_id, ts DESC, id DESC) x
      JOIN holdings h ON h.contract = x.contract AND h.token_id = x.token_id WHERE h.owner <> x.to_addr`),
  );
  assert.deepEqual(wrong, []);
  await database.close();
});
