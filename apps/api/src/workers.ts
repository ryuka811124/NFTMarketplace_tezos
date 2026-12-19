// Background work: the chain indexer and the statistics it feeds. Runs inside
// the API process with the embedded database, or on its own (npm run indexer).

import type { Config } from "./config";
import type { Db } from "./db/client";
import { collections } from "./db/schema";
import { indexOnce, refreshStats } from "./indexer/indexer";
import { tzktClient } from "./indexer/tzkt";

export type Log = (msg: string) => void;

/** Repeat `run` until stopped. Errors are logged and the loop goes on. */
export function loop(name: string, everyMs: number, run: () => Promise<unknown>, log: Log) {
  let stopped = false;
  let wake = () => {};
  const done = (async () => {
    while (!stopped) {
      try {
        await run();
      } catch (err) {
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

/** Returns a function that stops everything. */
export function startIndexer(db: Db, config: Config, log: Log) {
  const tzkt = tzktClient(config.tzktUrl);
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
      // Figures such as 24-hour volume move with the clock too, so refresh them at least every minute.
      if (Date.now() - statsAt > 60_000) {
        await refreshStats(db);
        statsAt = Date.now();
      }
    },
    log,
  );
}
