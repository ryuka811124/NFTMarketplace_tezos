// Figures for Prometheus. Those about the database are read when somebody asks,
// so the API and the worker both give them, whichever is running.

import { createServer } from "node:http";
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from "@prometheus-io/client";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { rowsOf, type Db } from "../db/client";
import { indexerState } from "../db/schema";
import { queueStats } from "../jobs";
import { workerFacts } from "../workers";
import { sameText } from "../secret";

/** What a blocked page element was, as browsers report it. Anything else is "other". */
const DIRECTIVES = ["script-src", "style-src", "img-src", "connect-src", "font-src", "frame-src", "worker-src", "media-src", "base-uri", "form-action"];

export type Metrics = ReturnType<typeof openMetrics>;

export function openMetrics(db: Db) {
  const registry = new Registry();
  const registers = [registry];

  const seconds = new Histogram({
    name: "terrastra_http_request_seconds",
    help: "Time to answer a request",
    labelNames: ["method", "route", "status"] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers,
  });
  const csp = new Counter({ name: "terrastra_csp_reports_total", help: "Page elements blocked by the Content Security Policy", labelNames: ["directive"] as const, registers });

  new Gauge({
    name: "terrastra_jobs",
    help: "Background jobs by kind: waiting, late (due for over 5 minutes) or failed for good",
    labelNames: ["kind", "state"] as const,
    registers,
    async collect() {
      this.reset();
      for (const q of await queueStats(db)) {
        this.set({ kind: q.kind, state: "waiting" }, q.waiting);
        this.set({ kind: q.kind, state: "late" }, q.late);
        this.set({ kind: q.kind, state: "failed" }, q.failed);
      }
    },
  });
  const main = async () => (await db.select().from(indexerState).where(eq(indexerState.name, "main")))[0];
  new Gauge({
    name: "terrastra_indexer_level",
    help: "The last Tezos block in the database",
    registers,
    async collect() {
      const state = await main();
      if (state) this.set(state.level);
      else this.remove();
    },
  });
  new Gauge({
    name: "terrastra_indexer_updated_seconds",
    help: "When that block was written, in Unix time",
    registers,
    async collect() {
      const state = await main();
      if (state) this.set(state.updatedAt.getTime() / 1000);
      else this.remove();
    },
  });
  // Only the process that indexes knows the chain's head.
  new Gauge({
    name: "terrastra_indexer_lag_blocks",
    help: "Final blocks that are not in the database yet",
    registers,
    collect() {
      if (workerFacts.lag == null) this.remove();
      else this.set(workerFacts.lag);
    },
  });
  new Gauge({
    name: "terrastra_worker_last_success_seconds",
    help: "When each background loop last ran without an error, in Unix time",
    labelNames: ["loop"] as const,
    registers,
    collect() {
      for (const [name, l] of workerFacts.loops) if (l.okAt) this.set({ loop: name }, l.okAt / 1000);
    },
  });
  new Counter({
    name: "terrastra_worker_errors_total",
    help: "Failed runs of each background loop",
    labelNames: ["loop"] as const,
    registers,
    collect() {
      this.reset();
      for (const [name, l] of workerFacts.loops) this.inc({ loop: name }, l.errors);
    },
  });

  return {
    registry,
    /** Add memory, CPU and event loop figures. Once per process. */
    withProcess() {
      collectDefaultMetrics({ register: registry });
      return this;
    },
    countCsp: (directive: string) => csp.inc({ directive: DIRECTIVES.find((d) => directive.startsWith(d)) ?? "other" }),
    /** Time every request, by route and not by address, so the number of series stays small. */
    watch(app: FastifyInstance) {
      app.addHook("onResponse", async (req, reply) => {
        const route = req.routeOptions.url ?? "none";
        if (route !== "/metrics") seconds.observe({ method: req.method, route, status: String(reply.statusCode) }, reply.elapsedTime / 1000);
      });
    },
  };
}

/** Does the database answer within two seconds? */
export async function databaseReady(db: Db): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(resolve, 2_000, false)));
  try {
    return await Promise.race([db.execute(sql`select 1 as one`).then((r) => rowsOf(r).length === 1), late]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export const mayReadMetrics = (token: string | undefined, header: string | undefined) => !!token && !!header?.startsWith("Bearer ") && sameText(header.slice(7), token);

/** /ready and /metrics for the worker, which has no API of its own. */
export async function serveWorker(db: Db, { port, host, token }: { port: number; host: string; token?: string }) {
  const metrics = openMetrics(db).withProcess();
  const server = createServer(async (req, res) => {
    try {
      if (req.url === "/ready") {
        const ok = await databaseReady(db);
        return res.writeHead(ok ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify({ ok }));
      }
      if (req.url === "/metrics" && mayReadMetrics(token, req.headers.authorization)) {
        const body = await metrics.registry.metrics();
        return res.writeHead(200, { "content-type": metrics.registry.contentType }).end(body);
      }
      res.writeHead(404).end();
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  return () => new Promise<void>((resolve) => server.close(() => resolve()));
}
