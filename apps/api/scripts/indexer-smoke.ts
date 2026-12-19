// Index the last few hundred blocks of a real FA2 contract into a throwaway
// in-memory database and print what was found. Checks the indexer against the
// live TzKT API without touching any real database.
//
//   npm run indexer:smoke -- <KT1 contract> [levels=300] [tzkt=https://api.tzkt.io]

import { sql } from "drizzle-orm";
import { openDatabase, rowsOf } from "../src/db/client";
import { collections } from "../src/db/schema";
import { indexOnce } from "../src/indexer/indexer";
import { tzktClient } from "../src/indexer/tzkt";

const [contract, levelsArg, base = "https://api.tzkt.io"] = process.argv.slice(2);
if (!contract?.startsWith("KT1")) {
  console.error("usage: npm run indexer:smoke -- <KT1 contract> [levels] [tzkt url]");
  process.exit(1);
}
const tzkt = tzktClient(base);
const database = await openDatabase({ pgliteDir: "memory" });
await database.migrate();
await database.db.insert(collections).values({
  slug: "smoke", contract, name: "Smoke test", category: "art", creator: "-", creatorAddr: "-", supply: 0, indexed: true,
  display: { style: "strata", palette: [], cover: "", itemNoun: "Token", traitSpec: {} },
});
const head = await tzkt.headLevel();
const start = head - Number(levelsArg ?? 300);
const last = await indexOnce(database.db, tzkt, { startLevel: start, chunk: 100, log: console.log });
const count = async (table: string) =>
  rowsOf<{ n: number }>(await database.db.execute(sql.raw(`SELECT count(*)::int AS n FROM ${table}`)))[0].n;
console.log({ from: start, to: last, head, tokens: await count("tokens"), holdings: await count("holdings"), activity: await count("activity") });
console.log(rowsOf(await database.db.execute(sql`SELECT kind, token_id, from_addr, to_addr, op_hash, ts FROM activity ORDER BY ts DESC LIMIT 3`)));
console.log(rowsOf(await database.db.execute(sql`SELECT token_id, name, media FROM tokens LIMIT 2`)));
await database.close();
