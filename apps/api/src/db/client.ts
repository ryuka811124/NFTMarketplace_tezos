// One database layer for two engines: PostgreSQL in production (DATABASE_URL)
// and embedded PGlite for local development and tests, so neither needs Docker.

import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface Database {
  db: Db;
  engine: "postgres" | "pglite";
  migrate(): Promise<void>;
  close(): Promise<void>;
}

/** Any number, the same in every process. */
const MIGRATING = 8_417_200_911;

const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../drizzle");

export async function openDatabase(opts: { url?: string; pgliteDir?: string }): Promise<Database> {
  if (opts.url) {
    const pool = new pg.Pool({ connectionString: opts.url, max: 10, connectionTimeoutMillis: 10_000 });
    // A connection lost while idle, as when the server restarts, is replaced at
    // the next query. Without this it would end the process.
    pool.on("error", (err) => console.error(`database connection lost: ${err.message}`));
    const db = drizzlePg(pool, { schema });
    return {
      db: db as unknown as Db,
      engine: "postgres",
      // The API and the worker start together: one migrates, the others wait for it.
      async migrate() {
        const client = await pool.connect();
        try {
          await client.query("SELECT pg_advisory_lock($1)", [MIGRATING]);
          await migratePg(drizzlePg(client), { migrationsFolder });
        } finally {
          // Closing the connection gives the lock back.
          client.release(true);
        }
      },
      close: () => pool.end(),
    };
  }
  const dir = opts.pgliteDir && opts.pgliteDir !== "memory" ? opts.pgliteDir : undefined;
  // PGlite creates only the last folder of the path, so make the parents first.
  if (dir) mkdirSync(dir, { recursive: true });
  const client = new PGlite({ dataDir: dir, extensions: { pg_trgm } });
  await client.waitReady;
  const db = drizzlePglite(client, { schema });
  return {
    db: db as unknown as Db,
    engine: "pglite",
    migrate: () => migratePglite(db, { migrationsFolder }),
    close: () => client.close(),
  };
}

/** Rows from a raw `db.execute(sql...)`, the same on both engines. */
export function rowsOf<T>(result: unknown): T[] {
  return ((result as { rows?: T[] }).rows ?? []) as T[];
}
