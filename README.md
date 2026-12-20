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
| `npm test` | Runs the shared, API and indexer tests, on an in-memory database. With `TEST_DATABASE_URL`, the API tests run on that PostgreSQL server, each file in a new database that is deleted afterwards. |
| `npm run build` | Builds the web app. |
| `npm run indexer` | Follows the chain through TzKT as a separate process, writes collections, owners, listings, offers, drops and sales to the database, and runs the background jobs. Needs `DATABASE_URL`; with the embedded database the API runs the indexer itself. |
| `npm run test:e2e -w @terrastra/web` | Builds the site and tests it in Chrome with a test wallet and a stand-in Tezos node: buying, listing, offers, drops, minting, property, rent, investor checks, quests and the admin page, and that no page breaks the security policy. Run `python contracts/build.py all` first. |
| `npm run check:calls -w @terrastra/web` | Checks every contract call the site can send against the compiled contracts, on a test node. Sends nothing. Run `python contracts/build.py all` first. |
| `npm run chain -w @terrastra/api` | The admin's calls to the deployed contracts, through the multisig: pause, allow a collection, set up a drop, replace the KYC operator. `-- check` simulates each of them on a test node. |
| `npm run secrets:rotate -w @terrastra/api` | Encrypts documents and webhook secrets again when `APP_SECRET` is replaced: see the [runbook](docs/RUNBOOK.md). |
| `npm run deploy:check -w @terrastra/api` | Type-checks the compiled contracts on a test node. `npm run deploy` originates them: see [contracts/README.md](contracts/README.md). |
| `npm run test:contracts` | Runs the contract scenarios. Needs SmartPy: see [contracts/README.md](contracts/README.md). |

### Run it in containers

[compose.yml](compose.yml) starts PostgreSQL, the API, the worker (indexer and background jobs) and the
site. Optional parts are an IPFS node, a virus scanner, Prometheus with alerts, and HTTPS.

```bash
cp deploy/example.env .env      # then fill in the empty values; the file says how
docker compose up -d --build    # http://localhost:3000
```

For a real site, set the `https` addresses and `SEED_DEMO=false` in `.env`, start with `--profile proxy
--profile monitoring`, and run [deploy/backup.sh](deploy/backup.sh) every day. The `NEXT_PUBLIC_` values and
`API_PUBLIC_URL` are built into the site's image: build it again after changing them.
[docs/RUNBOOK.md](docs/RUNBOOK.md) says what to do when something breaks.

### Layout

| Folder | What it holds |
|---|---|
| `apps/web` | The Next.js front end, with wallet connection through Beacon and sign-in to the API. |
| `apps/api` | The Fastify API on PostgreSQL (Drizzle ORM): catalogue, search, activity, wallet sign-in, profiles, watchlists, likes, uploads with IPFS pinning and an image proxy, notifications (site, email, Telegram, browser), price alerts, a live stream, partner keys and webhooks, moderation, investor checks, property data rooms and rent, sets, quests and the journal, plus the TzKT indexer, a job queue and metrics. |
| `packages/shared` | Types, formatting helpers and the sign-in message encoding, shared by the web app and the API. |
| `contracts` | The SmartPy contracts (marketplace, collections, drops, verification registry, property units, rent, multisig), their scenarios and the build for origination. |
| `deploy`, `compose.yml` | Container images, the stack, alerts and the backup script. |
| `docs` | The runbook. |

---

## What Terrastra is

Terrastra is a marketplace on Tezos for three kinds of on-chain assets:

| Asset | What people trade |
|---|---|
| **Real estate** | Tokenized interests in properties issued through TERRACITY, with valuation, target yield and rent shown on every lot. Only verified investors can buy or hold them. |
| **Games** | Avatars, items, cosmetics and season passes for Liquen Arena. The wallet a player trades with is their in-game inventory. |
| **Art** | Generative editions, 3D sculpture, photography and 1/1 works, with creator royalties paid on every sale. |

The site, the API, the chain indexer and the contracts are built and tested. Every page reads from the API, and buying, listing, offers, transfers, drops, minting and rent are sent to the wallet for items in an on-chain collection, once the contracts are deployed and their addresses are in the API's settings.

**The contracts are not yet deployed or audited**, so what the site shows today is a demo catalogue, marked as such. Token prices are live.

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

## Where the product stands

Built and tested, and what is left before a launch. Nothing in the second column can be done from this
repository alone.

| Area | Built | Still needed |
|---|---|---|
| **Wallets and identity** | Beacon wallets, sign-in by signature, profiles, watchlists and likes tied to the address. | Trying it with each real wallet on Shadownet. |
| **Contracts** | Marketplace, collections, drops, verification registry, property units, rent and the multisig that administers them, with scenarios for each and a tool for the admin's calls. | Deploying them, an independent audit, and choosing the multisig's signers. |
| **Data** | Indexer on TzKT, search, analytics, portfolios with gains and a tax file, live updates, notifications on the site and by email, Telegram and browser. | Accounts with the providers: SMTP, a Telegram bot, IPFS pinning. |
| **Property** | Investor checks (Persona, or by hand), transfer rules on the chain, data room with a list of readers, valuations, rent payouts, map. | Securities counsel's written approval, and a contract with the identity provider. |
| **Links between platforms** | Keys for Liquen Arena and TERRACITY to report matches, events and equipped items; webhooks; sets, quests and badges. | The two platforms calling them. |
| **Trust and safety** | Reports, verified badges, hiding and bans, sanctions lists, wash-trade checks, look-alike images, permits against bots on drops. | Terms of service, a privacy policy, risk notices, and people to answer reports. |
| **Operations** | Containers, security policy, metrics, alerts, error reports, backups and a [runbook](docs/RUNBOOK.md). | A server, a Sentry project, somebody on call, a bug bounty. |

### Decisions still open
- **Fees:** confirm the 1.5% marketplace fee and the default royalty for property tokens.
- **Settlement currency for property:** tez only, or a USD stablecoin as well.
- **Game items:** how far their use in play can go beyond cosmetics.
