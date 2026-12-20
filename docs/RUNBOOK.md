# Runbook

What to do when something goes wrong with a running Terrastra. The commands are for the containers in
[compose.yml](../compose.yml) and run in the repository root on the server. Commands that start with
`npm run chain` need the repository and `npm ci --ignore-scripts`, and read the contract addresses from
`apps/api/.env`.

**The first five minutes of any incident**

1. Say in the team's channel that you are on it, and note the time. Keep writing down what you do.
2. Are people losing tokens or tez, or could they? Pause the marketplace first and look for the cause later.
3. Look at `docker compose ps`, `docker compose logs --since 15m api worker web`, Prometheus and Sentry.

## Pause the marketplace contract

Stops new listings, purchases, offers and accepting offers. Sellers can still cancel listings and bidders
can still take back offers. Nothing is held for sellers: their tokens stay in their wallets.

The admin is a multisig, so this takes as many signers as it asks for. Each signer uses their own key,
typed on their own computer, never saved to a file:

```bash
read -rs ADMIN_SECRET_KEY && export ADMIN_SECRET_KEY      # paste the key, then Enter
npm run chain -w @terrastra/api -- status                 # who signs, what is open
npm run chain -w @terrastra/api -- pause                  # first signer: proposes and approves
npm run chain -w @terrastra/api -- approve 4              # other signers, with the number from status
npm run chain -w @terrastra/api -- execute 4              # any signer, once there are enough approvals
```

Read what `approve` shows before you type yes. It should say `set_paused` on the marketplace: `true`.

Then put a notice on the site (a journal article) and tell people not to sign anything they did not start.
`resume` opens it again, in the same way. Other switches: `stop-collection <KT1>` for one collection,
`drop-active <id> off` for one drop.

> Practise this on Shadownet with the real signers before launch, and write down how long it takes. Can
> enough of them be reached at night? If not, change who signs.

## Replace the KYC operator key

The operator can only write investor flags to the registry, but a thief could approve themselves.

1. Make a new key, and send its address a few tez for fees.
2. `npm run chain -w @terrastra/api -- kyc-operator <old address> off`, then the same with the new address
   and `on`. Approve and execute both. If the key leaked, do the first one now and the second when you can.
3. Put the new key in `KYC_OPERATOR_KEY` and restart: `docker compose up -d worker api`.
4. If it leaked, compare the registry with our decisions. This lists investors on the chain that we never approved:

   ```bash
   docker compose exec db psql -U terrastra -c "
     SELECT a.address, a.tier, a.updated_at FROM allowlist a
     WHERE a.tier > 0 AND NOT EXISTS (SELECT 1 FROM kyc_checks k WHERE k.address = a.address AND k.status = 'approved')"
   ```

   `npm run chain -w @terrastra/api -- block-investor <address> on` stops each of them from receiving units.

The drop guard (`DROP_GUARD_KEY`) is simpler: make a new key, restart, and configure the drops that are
not selling yet again with the new `dropGuard` from `/v1/config`. A drop that is already selling keeps its
guard. Stop it with `drop-active <id> off` if the key leaked and bots are using it.

## A multisig signer lost a key, or it leaked

`npm run chain -w @terrastra/api -- signers <all addresses, with the new one> <approvals needed>`. Every open
proposal becomes void, so one that a thief made cannot be carried out later. Below the number of approvals
needed, nobody can recover the contracts: never let it come down to that.

## Restore the database

Everything from the chain can be indexed again, but accounts, messages, documents, investor decisions and
journal articles exist only here. `deploy/backup.sh <folder>` makes a backup of the database and the files.

1. Stop what writes: `docker compose stop web api worker`.
2. Keep the broken database, whatever state it is in:

   ```bash
   docker compose exec db psql -U terrastra postgres -c 'ALTER DATABASE terrastra RENAME TO broken' -c 'CREATE DATABASE terrastra'
   docker compose exec -T db pg_restore -U terrastra --no-owner --exit-on-error -d terrastra < terrastra-<time>.dump
   ```

3. Files, if they are lost too and no S3 bucket is used:
   `docker compose run --rm -T --no-deps api tar -C /app/apps/api/.data -xzf - < terrastra-<time>.files.tar.gz`
4. `docker compose up -d`. The worker goes on from the last block in the backup and catches up by itself;
   watch `terrastra_indexer_lag_blocks` fall.
5. Tell users what is missing: what they saved between the backup and the failure.

With a managed PostgreSQL, use its point-in-time restore instead. It loses minutes, not a day. Restore a
backup into an empty database once a month: one that was never restored is a hope.

## APP_SECRET leaked or is lost

It encrypts property documents and webhook secrets, and signs links.

**It leaked.** Make a new one (`openssl rand -base64 32`) and encrypt everything again:

```bash
docker compose stop api worker web
# put the new secret in .env as APP_SECRET, then:
read -rs OLD_APP_SECRET && export OLD_APP_SECRET
docker compose run --rm -e OLD_APP_SECRET api node --import tsx scripts/rotate-secret.ts
docker compose up -d
```

It says how many files were done, and can be run again if it stops half way. Unsubscribe links in old
emails stop working. Whoever has the old secret and an old copy of the files can still read those.

**It is lost.** The documents cannot be read any more. Set a new one, ask the issuers to upload their
documents again, and ask partners to delete their webhooks and add them again.

## Other keys

| Key | If it leaks |
| --- | --- |
| `POSTGRES_PASSWORD` | `ALTER USER terrastra PASSWORD '...'` in `psql`, change `.env`, `docker compose up -d`. The database is not reachable from outside, so ask how it leaked. |
| `WEB_SERVER_KEY`, `METRICS_TOKEN` | Change it in `.env`, then `docker compose up -d`. |
| A partner's API key | Its owner revokes it on the developers page. |
| Persona, Pinata, SMTP, Telegram, S3 | Revoke it at the provider, put the new one in `.env`, then `docker compose up -d api worker`. |
| `VAPID_PRIVATE_KEY` | Browsers are tied to it: after a change everybody has to switch browser notifications on again. |
| An admin's wallet | Take the address out of `ADMIN_ADDRESSES`, restart, and read the admin log on `/admin`. |

## Alerts

| Alert | What it means | Look at first |
| --- | --- | --- |
| `ServiceDown` | The API or the worker does not answer. | `docker compose ps` and its logs; the disk (`df -h`) and memory. |
| `ApiErrors` | Over 2% of requests fail. | Sentry. Is it since a release? Go back to the last image: set `API_IMAGE` and `WEB_IMAGE`, then `docker compose up -d`. |
| `ApiSlow` | One request in twenty takes over 2 seconds. | Slow statements in `pg_stat_activity`; traces in Sentry. |
| `IndexerBehind`, `IndexerStopped` | The site shows old prices and owners. The contracts refuse sales that are no longer possible, so nobody loses tez. | `docker compose logs worker`. Does TzKT answer? Another one can be set as `TZKT_URL`. |
| `JobsLate` | Emails, webhooks and registry writes are waiting. | Is the worker running? |
| `JobsFailed` | Jobs were given up after 8 tries. | `SELECT kind, last_error, count(*) FROM jobs WHERE failed_at IS NOT NULL GROUP BY 1, 2`. |
| `RegistryJobFailed` | An approved investor is not in the registry. | The same. Often the operator has no tez for fees. |
| `PolicyBlocks` | The site's security policy stops scripts. | The API's log names them. After a release: a mistake in it. Without one: treat it as an attack. |

Once the cause is gone, failed jobs can be tried again:

```sql
UPDATE jobs SET failed_at = NULL, attempts = 0, locked_until = NULL, run_at = now() WHERE failed_at IS NOT NULL AND kind = 'registry';
```

## Afterwards

Within a week, write down what happened, when it was noticed and by whom, what was done, and what will
keep it from happening again. If personal data was involved, ask counsel the same day: some laws give 72
hours to report it.
