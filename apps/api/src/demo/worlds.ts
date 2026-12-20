// Demo sets, quests, matches and articles, beside the demo catalogue.

import { mulberry32 } from "@terrastra/shared";
import type { articles, itemSets, quests } from "../db/schema";

const HOUR = 3_600_000;

export const DEMO_SETS: (Omit<typeof itemSets.$inferInsert, "endsAt"> & { endsInDays?: number })[] = [
  {
    slug: "staunton-four",
    name: "Staunton Four",
    blurb: "Pawn, knight, bishop and rook in the Staunton style.",
    collection: "grandmaster-sets",
    pieces: ["Pawn", "Knight", "Bishop", "Rook"].map((name) => ({ name, traits: { Piece: name, Style: "Staunton" } })),
  },
  {
    slug: "four-materials",
    name: "Four Materials",
    blurb: "Dice of obsidian, jade, ember and frost.",
    collection: "liquen-dice-forge",
    pieces: ["Obsidian", "Jade", "Ember", "Frost"].map((name) => ({ name, traits: { Material: name } })),
  },
  {
    slug: "season-01-tiers",
    name: "Season 01, three tiers",
    blurb: "A bronze, a silver and a gold pass.",
    collection: "arena-season-01",
    endsInDays: 60,
    pieces: ["Bronze", "Silver", "Gold"].map((name) => ({ name, traits: { Tier: name } })),
  },
];

export const DEMO_QUESTS: (typeof quests.$inferInsert)[] = [
  { slug: "first-piece", name: "First piece", blurb: "Buy anything on Terrastra.", badge: "Collector", steps: [{ kind: "buy", count: 1 }] },
  {
    slug: "three-worlds",
    name: "Three worlds",
    blurb: "Hold something from each side of Terrastra at the same time.",
    badge: "All-rounder",
    steps: [{ kind: "hold", count: 1, category: "estate" }, { kind: "hold", count: 1, category: "games" }, { kind: "hold", count: 1, category: "art" }],
  },
  {
    slug: "ecosystem-tour",
    name: "Around the ecosystem",
    blurb: "One step on each platform: TERRACITY, Liquen Arena and Terrastra.",
    badge: "Explorer",
    steps: [
      { kind: "event", event: "terracity.visit-property", count: 1, label: "Look at a property on TERRACITY" },
      { kind: "play", count: 3 },
      { kind: "buy", count: 1, category: "games" },
    ],
  },
  { slug: "staunton", name: "Classic taste", blurb: "Complete the Staunton Four set.", badge: "Grandmaster", steps: [{ kind: "set", set: "staunton-four" }] },
];

const GAMES: Record<string, string[]> = {
  "liquen-dice-forge": ["Backgammon"],
  "arena-boards": ["Backgammon"],
  "grandmaster-sets": ["Chess, blitz", "Chess, rapid", "Chess, bullet"],
  "arena-season-01": ["Backgammon", "Chess, blitz"],
  "arena-avatars": ["Backgammon", "Chess, rapid"],
};

/** Matches between owners of a demo collection's items. The first player wins, or nobody does. */
export function demoMatches(slug: string, items: { id: number; owner: string }[], count: number, now: Date) {
  const games = GAMES[slug];
  if (!games || items.length < 2) return [];
  const r = mulberry32(slug.length * 7919);
  const pick = () => items[Math.floor(r() ** 1.6 * items.length)];
  return Array.from({ length: count }, (_, i) => {
    const a = pick();
    let b = pick();
    if (b === a) b = items[(items.indexOf(a) + 1) % items.length];
    const draw = r() < 0.08;
    return {
      ref: `demo:${slug}:${i}`,
      game: games[Math.floor(r() * games.length)],
      endedAt: new Date(now.getTime() - Math.floor(r() * 90 * 24) * HOUR),
      players: [{ ...a, result: draw ? ("draw" as const) : ("win" as const) }, { ...b, result: draw ? ("draw" as const) : ("loss" as const) }],
    };
  });
}

export const DEMO_ARTICLES: (Omit<typeof articles.$inferInsert, "publishedAt" | "author"> & { daysAgo: number })[] = [
  {
    slug: "how-property-units-work",
    kind: "guide",
    title: "How property units work",
    summary: "What you hold, how rent reaches you, and which figures to compare before you buy.",
    cover: "azure-cove",
    collections: ["azure-cove", "cascade-house"],
    daysAgo: 3,
    body: `A property on Terrastra belongs to a company made for it, an SPV. A unit is a share of that company, written as a token on Tezos.

## Who can hold a unit

Only addresses that passed an investor check. The token itself looks this up at every transfer, so a unit cannot end up with an address that is not on the list.

## How rent reaches you

- The issuer pays the rent of a period into a contract.
- Each holder's share is set from the units held at one block.
- You collect your share from your profile. Nothing is sent by itself, and you have at least a year.

## Two prices to compare

The **Property** tab of a collection draws two lines. One is what appraisers say the building is worth. The other is what buyers paid for single units, times all units.

> If the second line is far above the first, buyers pay more than the appraisal for each unit.

Look at an example:

/collection/azure-cove

This is a demo property, and its figures are made up.`,
  },
  {
    slug: "finish-a-set",
    kind: "guide",
    title: "Finish a set without paying for the same piece twice",
    summary: "Sets show which pieces you hold, and the cheapest offer for each gap.",
    cover: "grandmaster-sets",
    collections: ["grandmaster-sets", "liquen-dice-forge"],
    daysAgo: 9,
    body: `A set is a group of items that belong together: chess pieces in one style, or a pass of each season tier.

Open [Sets](/sets) with your wallet connected. Pieces you hold are ticked. For every gap you see the cheapest one for sale, and one button puts all of them in your cart.

### What counts

- Any item with the right traits fills a piece. It does not matter which number it is.
- Pieces count while you hold them. If you sell one, the gap is back.
- A complete set can finish a [quest](/quests) and give you a badge. Badges have no cash value.

/collection/grandmaster-sets`,
  },
  {
    slug: "featured-chromatic-strata",
    kind: "feature",
    title: "Featured: Chromatic Strata",
    summary: "777 pours, each photographed once, at its peak.",
    cover: "chromatic-strata",
    collections: ["chromatic-strata"],
    daysAgo: 16,
    body: `Every work in *Chromatic Strata* is one pour of acrylic, caught at the moment before the layers close.

The series is a demo collection, which makes it a good place to try the tools for art:

- **Provenance** on an item's page lists every owner since the mint.
- The artist's page adds up works, collectors and creator earnings.
- Trait floors in the Analytics tab show what each kind of work sells for.

/collection/chromatic-strata`,
  },
];
