# Terrastra

**The Tezos NFT marketplace of the Terraloom ecosystem: real estate, games and art in one place.**

## Run

Requires **Node.js 24**. No database server is needed for development: the API uses an embedded
PostgreSQL (PGlite) unless `DATABASE_URL` is set.

```bash
npm ci --ignore-scripts   # dependencies need no install scripts
npm run dev:api           # terminal 1: API on http://localhost:4000, with the demo catalogue
npm run dev               # terminal 2: web app on http://localhost:3000
```

The web app reads everything from the API, so keep both running. To change settings, copy
`apps/web/.env.example` to `apps/web/.env.local` and `apps/api/.env.example` to `apps/api/.env`. Both
files explain each setting. Demo items are marked as such: buying one is simulated in the browser and
never reaches Tezos. `npm run db:reset -w @terrastra/api` deletes the local embedded database, and the
next start fills a new one.

| Command | What it does |
|---|---|
| `npm run lint` | Type-checks every workspace. |
| `npm test` | Runs the shared, API and indexer tests (the API tests use an in-memory database). |
| `npm run build` | Builds the web app. |
| `npm run indexer` | Follows the chain through TzKT as a separate process, writes collections, owners, listings, offers, drops and sales to the database, and runs the background jobs. Needs `DATABASE_URL`; with the embedded database the API runs the indexer itself. |
| `npm run test:e2e -w @terrastra/web` | Builds the site and tests it in Chrome with a test wallet and a stand-in Tezos node: buying, listing, offers, transfers, drop mints and sign-in. Run `python contracts/build.py all` first. |
| `npm run check:calls -w @terrastra/web` | Checks every contract call the site can send against the compiled contracts, on a test node. Sends nothing. Run `python contracts/build.py all` first. |
| `npm run deploy:check -w @terrastra/api` | Type-checks the compiled contracts on a test node. `npm run deploy` originates them: see [contracts/README.md](contracts/README.md). |
| `npm run test:contracts` | Runs the contract scenarios. Needs SmartPy: see [contracts/README.md](contracts/README.md). |

### Layout

| Folder | What it holds |
|---|---|
| `apps/web` | The Next.js front end, with wallet connection through Beacon and sign-in to the API. |
| `apps/api` | The Fastify API on PostgreSQL (Drizzle ORM): catalogue, search, activity, wallet sign-in, profiles, watchlists, likes, uploads with IPFS pinning and an image proxy, notifications (site, email, Telegram, browser), price alerts, a live stream, partner keys and webhooks, plus the TzKT indexer and a job queue. |
| `packages/shared` | Types, formatting helpers and the sign-in message encoding, shared by the web app and the API. |
| `contracts` | The SmartPy contracts (marketplace, collections, drops, verification registry, property units, rent, multisig), their scenarios and the build for origination. |

---

## What Terrastra is

Terrastra is a marketplace on Tezos for three kinds of on-chain assets:

| Asset | What people trade |
|---|---|
| **Real estate** | Tokenized interests in properties issued through TERRACITY, with valuation, target yield and rent shown on every lot. Only verified investors can buy or hold them. |
| **Games** | Avatars, items, cosmetics and season passes for Liquen Arena. The wallet a player trades with is their in-game inventory. |
| **Art** | Generative editions, 3D sculpture, photography and 1/1 works, with creator royalties paid on every sale. |

The front end is nearly complete. It covers browsing and search, collections and item pages, the cart and checkout, offers, drops, minting and property tokenization forms, the profile and portfolio pages, and live token prices with charts.

Wallets now connect through Beacon, and signing in with the wallet ties profiles, watchlists and likes to the address. The API, the chain indexer and the contracts are built and tested, and every page reads its data from the API. Buying, listing, offers, transfers and drop mints are sent to the wallet for items in an on-chain collection, and the Create page mints art and game items with their media on IPFS, once the contracts are deployed and their addresses and an IPFS provider are in `apps/api/.env`. The contracts are not yet deployed or audited, so the demo catalogue is what the site shows today. Token prices are live.

## Terrastra and the Terraloom ecosystem

**Terraloom** is the new digital ecosystem. The name joins *terra* (land, the real world) and *loom* (the frame that weaves threads into one fabric). It weaves property, play and art together so that value made in one place can be used in another.

| Part | Role in Terraloom |
|---|---|
| **TERRACITY** | Real-estate platform. Each property sits in its own legal entity (SPV), and its units are issued as tokens on Tezos. |
| **Liquen Arena** | Gaming platform, with backgammon and chess live today. Game items are tokens the player owns. |
| **Terrastra** | The shared marketplace. Property units, game items and art are listed, priced, bought and resold here. |
| **Tezos** | The common base. Prices, fees, royalties and settlement are in tez (ꜩ). |

**Terrastra's role** is the trading layer that holds the ecosystem together:

- **One identity.** The same Tezos address works in TERRACITY, Liquen Arena and Terrastra. There is no separate account per platform.
- **One market.** Each platform issues its own assets, and all of them trade in one place with one set of prices and one activity history.
- **Value that moves between worlds.** A property holder earns rent, a player uses an item in a match, an artist earns royalties on resale, and all of them meet in the same market.

```mermaid
flowchart LR
  TC["TERRACITY<br/>property tokens"] --> TS
  LA["Liquen Arena<br/>game items"] <--> TS
  AR["Artists and creators<br/>art editions"] --> TS
  TS["Terrastra<br/>marketplace"] --- W(("One Tezos<br/>wallet"))
```

**RedSwan** is the company behind Terraloom. Its website, [redswan.us.com](https://redswan.us.com/), is the official company site and is not part of the ecosystem, so the site footer lists it separately under *Official Company*.

---

## Turning Terrastra into a product

To launch, Terrastra needs the areas below. Together they decide whether Terraloom can exist as one connected ecosystem, and whether it can last.

### 1. Wallet connection and identity
- Connect self-custodial wallets (Temple, Kukai, Umami and other Beacon wallets) through Beacon (TZIP-10) and Taquito. Keys never leave the user's wallet.
- Sign-in by wallet signature, so the same address is recognised across TERRACITY, Liquen Arena and Terrastra.
- Profiles, favourites and watchlists tied to the address instead of the browser.

### 2. Smart contracts
- **Marketplace contract:** listings, offers, cart and sweep purchases. Royalties (TZIP-21) and the marketplace fee are paid in the same transaction as each sale.
- **FA2 tokens:** art editions, game items that Liquen Arena can read, and property units.
- **Property tokens with a transfer allowlist,** so units can only move between verified holders.
- **Drop contract:** timed mints with per-wallet limits.
- Independent security audit, a multisig for admin keys and a clear upgrade policy before mainnet.

### 3. Backend and data
- An indexer (TzKT or DipDup) that turns on-chain events into collections, items, prices, offers and activity.
- An API that replaces today's mock data: search, filters, floor prices, volume, sparklines and portfolios.
- Token metadata and media on IPFS with reliable pinning, plus an image CDN for fast pages.
- Notifications for outbid offers, completed sales, upcoming drops and rent payments.

### 4. Real-estate compliance
- A regulated KYC and accreditation provider. Personal data stays off-chain; only an allowlist flag is written on-chain.
- Legal review of selling and reselling property interests: securities rules, broker-dealer requirements, permitted jurisdictions and lock-up periods.
- A document vault for each property (SPV papers, appraisals, reports) and an automated rent distribution to token holders.

### 5. Links between the ecosystem platforms
- A shared token and metadata standard, so an asset minted on any platform shows correctly everywhere.
- TERRACITY issues property units directly into Terrastra listings.
- Liquen Arena reads game items from the player's wallet, and items bought on Terrastra appear in the game without extra steps.
- Shared events across the platforms, such as property-themed tournaments and artist-made game skins, that give holders a reason to move between worlds.

### 6. Economy: how Terraloom thrives
- **Revenue:** a marketplace fee on each sale (1.5% proposed), fees on primary mints and drops, and issuance fees for tokenized properties.
- **Reasons to hold:** rent income for property holders, real in-game use for game items, and lasting royalties for artists.
- **Liquidity:** collection and trait offers, sweep buying, and a settlement option in a USD stablecoin next to tez for property.
- **Creators:** simple tools to launch collections and drops, fair royalties, and featured placement for new work.
- Game items stay cosmetic unless legal review approves anything more, so the economy does not drift into gambling.

### 7. Trust and safety
- Verified collections and issuers, and reporting for stolen artwork or copyright claims.
- Detection of wash trading, fake collections and phishing links.
- Terms of service, a privacy policy, risk notices for property interests, and user support.

### 8. Operations
- Hosting, monitoring, error tracking and automated tests for every release.
- A bug bounty and an incident plan for contract or key problems.
- Analytics on how people move between TERRACITY, Liquen Arena and Terrastra, to guide what to build next.

### Decisions still open
- **Fees:** confirm the 1.5% marketplace fee and the default royalty for property tokens.
- **Settlement currency for property:** tez only, or a USD stablecoin as well.
- **Game items:** how far their use in play can go beyond cosmetics.
