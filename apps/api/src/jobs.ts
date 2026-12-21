// A job queue in the database: work that must survive a restart and be tried
// again when another service fails. Several workers can share it.

import { and, eq, isNull, sql } from "drizzle-orm";
import { rowsOf, type Db } from "./db/client";
import { jobs } from "./db/schema";

export type JobKind = "email" | "telegram" | "push" | "webhook" | "registry";
export type Handlers = Partial<Record<JobKind, (payload: never) => Promise<void>>>;

/** Thrown by a handler when trying again is useless. */
export class GiveUp extends Error {}

const MAX_ATTEMPTS = 8;
/** 30 s, 1 min, 2 min and so on: about an hour in all. */
const backoff = (attempt: number) => 30_000 * 2 ** (attempt - 1);

/** With a key, the same job is not queued twice. */
export async function enqueue(db: Db, list: { kind: JobKind; payload: object; key?: string; runAt?: Date }[]) {
  if (list.length) await db.insert(jobs).values(list).onConflictDoNothing();
}

/**
 * Run jobs that are due. Returns how many were taken. Without `at` (which
 * tests give to move time), "due" is judged by the database's clock: a job's
 * run_at comes from that clock, in microseconds, so the app's clock, in
 * milliseconds and maybe a little behind, would miss a job queued just now.
 */
export async function runJobs(db: Db, handlers: Handlers, limit = 20, at?: Date): Promise<number> {
  const kinds = Object.keys(handlers);
  if (!kinds.length) return 0;
  const now = at ?? new Date();
  const clock = at ? sql`${at.toISOString()}::timestamptz` : sql`now()`;
  // The lock ends by itself, so a job is not lost with a worker that dies.
  const taken = rowsOf<{ id: string; kind: JobKind; payload: never; attempts: number }>(
    await db.execute(sql`
      UPDATE jobs SET attempts = attempts + 1, locked_until = ${clock} + interval '5 minutes'
      WHERE id IN (
        SELECT id FROM jobs
        WHERE failed_at IS NULL AND run_at <= ${clock}
          AND (locked_until IS NULL OR locked_until < ${clock})
          AND kind IN (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
        ORDER BY run_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING id, kind, payload, attempts`),
  );
  await Promise.all(
    taken.map(async (job) => {
      const id = Number(job.id);
      try {
        await handlers[job.kind]!(job.payload);
        await db.delete(jobs).where(eq(jobs.id, id));
      } catch (err) {
        const lastError = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        const over = err instanceof GiveUp || job.attempts >= MAX_ATTEMPTS;
        await db
          .update(jobs)
          .set({ lastError, lockedUntil: null, ...(over ? { failedAt: now } : { runAt: new Date(now.getTime() + backoff(job.attempts)) }) })
          .where(eq(jobs.id, id));
      }
    }),
  );
  return taken.length;
}

/** Jobs of each kind: waiting, due for over five minutes, and given up. */
export const queueStats = (db: Db) =>
  db
    .select({
      kind: jobs.kind,
      waiting: sql<number>`count(*) filter (where ${jobs.failedAt} is null)::int`,
      late: sql<number>`count(*) filter (where ${jobs.failedAt} is null and ${jobs.runAt} < now() - interval '5 minutes')::int`,
      failed: sql<number>`count(*) filter (where ${jobs.failedAt} is not null)::int`,
    })
    .from(jobs)
    .groupBy(jobs.kind);

/** Forget failed jobs after two weeks. */
export const dropOldJobs = (db: Db) => db.delete(jobs).where(and(sql`${jobs.failedAt} < now() - interval '14 days'`, sql`not ${isNull(jobs.failedAt)}`));
