// Background work: the chain indexer and the statistics it feeds. Runs inside
// the API process with the embedded database, or on its own (npm run indexer).

import type { Config } from "./config";
import type { Db } from "./db/client";
import { collections } from "./db/schema";
import { FINALITY_LEVELS, indexOnce, refreshStats } from "./indexer/indexer";
import { dropOldJobs, runJobs } from "./jobs";
import { jobHandlers, pollTelegram } from "./notify/channels";
import { checkAlerts, processFeed } from "./notify/feed";
import { registryJob, remindInvestors } from "./kyc";
import { refreshSanctions } from "./moderation";
import { openSecrets } from "./secret";
import { findWashTrades, learnWallets } from "./wash";
import { openBlobs } from "./media/blobs";
import { mediaLibrary } from "./media/library";
import { openPinner } from "./media/pin";
import { tzktClient } from "./indexer/tzkt";
import { report } from "./observe/sentry";
import { dropOldPermits } from "./permits";

export type Log = (msg: string) => void;

/** How the loops of this process are doing, for the metrics. */
export const workerFacts = {
  loops: new Map<string, { errors: number; okAt: number | null }>(),
  /** Final blocks not indexed yet. Null in a process that does not index. */
  lag: null as number | null,
};

/** Repeat `run` until stopped. Errors are logged and the loop goes on. */
export function loop(name: string, everyMs: number, run: () => Promise<unknown>, log: Log) {
  let stopped = false;
  let wake = () => {};
  const facts = { errors: 0, okAt: null as number | null };
  workerFacts.loops.set(name, facts);
  let failing = false;
  const done = (async () => {
    while (!stopped) {
      try {
        await run();
        facts.okAt = Date.now();
        failing = false;
      } catch (err) {
        facts.errors++;
        // The first failure in a row is news, the next ones are not.
        if (!failing) report(err, { loop: name });
        failing = true;
        log(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!stopped) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, everyMs);
          wake = () => (clearTimeout(t), resolve());
        });
      }
    }
  })();
  return async () => {
    stopped = true;
    wake();
    await done;
  };
}

const PALETTE = ["#0E1B2C", "#FF6B3D", "#F4C98B", "#3FD9A0", "#9C8CFF", "#F3F0EA"];

/** The shared studio contracts are collections like any other, added from the settings. */
export async function ensureStudios(db: Db, config: Config) {
  const studios = [
    { contract: config.STUDIO_CONTRACT, slug: "studio", name: "Terrastra Studio", category: "art" as const, itemNoun: "Artwork" },
    { contract: config.GAME_STUDIO_CONTRACT, slug: "game-studio", name: "Terrastra Game Studio", category: "games" as const, itemNoun: "Item" },
  ];
  for (const s of studios) {
    if (!s.contract) continue;
    await db
      .insert(collections)
      .values({
        slug: s.slug,
        contract: s.contract,
        name: s.name,
        category: s.category,
        creator: "Many creators",
        creatorAddr: s.contract,
        verified: true,
        description: "Work by independent creators, minted on the shared Terrastra studio contract. Each piece names its own creator and royalty.",
        supply: 0,
        indexed: true,
        display: { style: s.category === "art" ? "strata" : "dice", palette: PALETTE, cover: "", itemNoun: s.itemNoun, traitSpec: {} },
      })
      .onConflictDoNothing();
  }
}

/** Everything that runs on a schedule. Returns a function that stops it. */
export function startWorkers(db: Db, config: Config, log: Log) {
  const library = mediaLibrary(db, openBlobs(config), openPinner(config), config);
  const handlers = { ...jobHandlers(db, config, openSecrets(config)), registry: registryJob(db, config) };
  const stops = [
    startIndexer(db, config, log),
    loop("feed", 3_000, () => processFeed(db), log),
    loop("alerts", 30_000, () => checkAlerts(db), log),
    loop("jobs", 2_000, () => runJobs(db, handlers), log),
    loop("old jobs", 3_600_000, () => dropOldJobs(db), log),
    loop("old permits", 24 * 3_600_000, () => dropOldPermits(db), log),
    ...(config.TELEGRAM_BOT_TOKEN ? [loop("telegram", 1_000, () => pollTelegram(db, config), log)] : []),
    loop("investors", 6 * 3_600_000, () => remindInvestors(db), log),
    loop("wallets", 60_000, () => learnWallets(db, config.tzktUrl), log),
    loop("wash trades", 60_000, () => findWashTrades(db), log),
    ...(config.SANCTIONS_URLS.length ? [loop("sanctions", 24 * 3_600_000, async () => log(`sanctions lists name ${await refreshSanctions(db, config.SANCTIONS_URLS)} Tezos addresses`), log)] : []),
    loop("media", 10 * 60_000, () => library.maintain(), log),
  ];
  return async () => void (await Promise.all(stops.map((stop) => stop())));
}

function startIndexer(db: Db, config: Config, log: Log) {
  const client = tzktClient(config.tzktUrl);
  let head = 0;
  const tzkt = { ...client, headLevel: async () => (head = await client.headLevel()) };
  const roles = {
    marketplace: config.INDEXER_MARKETPLACE,
    drops: config.DROPS_CONTRACT,
    registry: config.REGISTRY_CONTRACT,
    rent: config.RENT_CONTRACT,
  };
  let statsAt = 0;
  return loop(
    "indexer",
    config.INDEXER_POLL_MS,
    async () => {
      const level = await indexOnce(db, tzkt, { ...roles, startLevel: config.INDEXER_START_LEVEL, log });
      if (level == null) return;
      workerFacts.lag = Math.max(0, head - FINALITY_LEVELS - level);
      // Figures such as 24-hour volume move with the clock too, so refresh them at least every minute.
      if (Date.now() - statsAt > 60_000) {
        await refreshStats(db);
        statsAt = Date.now();
      }
    },
    log,
  );
}
