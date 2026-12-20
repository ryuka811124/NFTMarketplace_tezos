// `npm run indexer`: the indexer and the background jobs, in a process of their own.

import { startReporting } from "../observe/sentry";

await startReporting("worker");
await import("./run");
