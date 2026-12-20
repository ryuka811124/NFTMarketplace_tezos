# Contracts

Tezos smart contracts for Terrastra, written in [SmartPy](https://smartpy.io). None of them has been
audited or deployed yet.

| File | What it is |
| --- | --- |
| `marketplace.py` | Fixed-price listings, cart purchases, and offers on a token, a set of tokens (trait offers) or a whole collection. Royalties and the fee are paid in the same operation as the sale. |
| `collection.py` | FA2 (TZIP-12) tokens for art and game items. Either curated by an admin, or a shared studio where anyone creates tokens. |
| `drops.py` | Timed primary sales with a supply cap and a limit per wallet. |
| `registry.py` | Who may hold property units: a verification tier and an expiry per address, and a block list. No personal data. |
| `property_token.py` | FA2.1 (TZIP-26) property units that check the registry and the lock-up on every transfer. |
| `rent.py` | Rent shares that holders collect themselves. |
| `multisig.py` | The admin of all the others. |
| `test_*.py` | Scenarios; `test_all.py` runs them all. |
| `build.py` | Compiles a contract to Michelson and Micheline JSON. |

## Set up

SmartPy runs on Linux and macOS. These contracts are tested with Python 3.12 and SmartPy 0.25.3.

```sh
cd contracts
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

## Test and build

```sh
.venv/bin/python test_all.py                                   # every scenario
.venv/bin/python build.py marketplace admin=KT1... treasury=KT1...
.venv/bin/python build.py                                      # lists each contract's settings
```

A test run exits with an error if any scenario fails. SmartPy writes each step's log and the compiled
contracts to `out/` (ignored by git). `build.py` writes to `build/`, and refuses to write a contract
SmartPy did not compile cleanly.

## Deploy

From the repository root:

```sh
npm run deploy:check -w @terrastra/api                         # type-checks every contract on a Shadownet node
DEPLOY_SECRET_KEY=edsk... npm run deploy -w @terrastra/api     # originates them
```

The second command publishes contracts on a public network and spends tez. It originates the multisig,
then the marketplace, the studio collection, drops, the registry and rent with the multisig as their
admin, and prints the lines to add to `apps/api/.env`. Add `-- --property` for a property token too.
The settings are described at the top of `apps/api/scripts/deploy.ts`. It refuses mainnet until it is
told the contracts are audited and, for property units, that counsel has approved them.

## How trading works

- **Listings do not hold the token.** The seller adds the marketplace as an operator on the FA2
  contract (`update_operators`) and calls `list_token`. If the seller later revokes that approval or
  moves the token, buying fails cleanly and nobody loses tez.
- **`buy` takes a list** of `(listing_id, amount)`, so a cart or a sweep is one operation. The tez
  sent must equal the total exactly. Editions can be bought in part; the rest stays listed.
- **Offers hold their tez** in the contract. With `token_id` set they cover one token; with
  `token_ids` any token of that set (a trait offer, at most 500 tokens); with neither, any token of the
  collection. A bidder can always take an offer back with `cancel_offer`, even while the marketplace is
  paused or after the offer expires.
- **Payouts**: the royalty goes to its receiver, the fee to the treasury, and the rest to the seller,
  all in the same operation. Nothing stays in the contract except open offers. A collection registered
  with `per_token = true` pays the royalty its `token_royalty` view names for the token.
- **Admin** (by command: `npm run chain -w @terrastra/api`): `set_collection` (nothing can be listed before this), `set_fee`, `set_treasury`,
  `set_paused` (stops new listings, purchases, offers and accepting offers) and a two-step handover
  (`propose_admin`, then `accept_admin` from the new address). Every contract hands over this way.

## How a drop works

1. The creator calls `create` on the collection with `amount = 0` and the full `max_supply`.
2. The creator calls `set_minter` with the drops contract.
3. The admin calls `configure_drop`. A drop can be changed until its first sale, and stopped at any time.

**Against bots**, a drop can name a `guard`, a public key. Each mint then needs a permit: the guard's
signature over the contract, the chain, the drop, the buyer and an expiry. The API signs permits with
`DROP_GUARD_KEY` for wallets that pass its checks (`apps/api/src/permits.ts`). The guard can do nothing
else: it cannot mint, change a drop or take payments.

Unit *n* of a **serial** drop is token `token_id + n`. The order is public: if some pieces are rarer,
reveal their metadata after the sale (`set_token_metadata`, then `freeze`).

## How property units work

- `transfer` checks that the receiver is verified at the class's tier, the sender is not blocked, the
  lock-up has ended and the token is not paused. An expired verification stops a holder from receiving
  more, not from selling.
- `forced_transfer` lets the admin move units for lost keys and court orders. It needs the SHA-256 of
  the document behind it and emits its own event. Tell buyers about it.
- `set_document` records the hash of a property document; the document itself stays off-chain.
- FA2.1 tickets are left out on purpose: an exported ticket could change hands without the registry.

**Rent** is paid in three steps: `open` with the tez, `allocate` the shares, `finalize`. Finalizing fails
unless the shares add up to exactly the amount sent. Holders then `claim`. Each distribution names the
token and the block level of the holdings it used, so anyone can recompute the shares.

## Events and the indexer

Every state change emits an event, which the API's indexer reads through TzKT
(`apps/api/src/indexer`). Keep the tags and field names in step with it.

| Contract | Tag | Fields |
| --- | --- | --- |
| Marketplace | `list` | `listing_id`, `fa2`, `token_id`, `seller`, `price` (per unit), `amount`, `expiry` |
| | `cancel` | `listing_id` |
| | `buy` | `listing_id`, `buyer`, `amount`, `price` (per unit) |
| | `offer` | `offer_id`, `fa2`, `token_id`, `token_ids`, `criteria`, `bidder`, `price`, `expiry` |
| | `cancel_offer` | `offer_id` |
| | `accept_offer` | `offer_id`, `seller`, `token_id` |
| | `collection` | `fa2`, `royalty_receiver`, `royalty_bps`, `per_token`, `active` |
| Collection | `create` | `token_id`, `creator`, `max_supply`, `royalty_receiver`, `royalty_bps` |
| | `minter`, `metadata`, `freeze` | the change |
| Drops | `drop` | `drop_id` and the drop's settings |
| | `drop_active` | `drop_id`, `active` |
| | `drop_mint` | `drop_id`, `buyer`, `amount`, `price`, `first_token_id` |
| Registry | `status` | `address`, `tier`, `expiry` |
| | `blocked`, `operator` | the change |
| Property token | FA2.1 events | `transfer_event`, `balance_update`, `total_supply_update`, `operator_update`, `allowance_update`, `token_metadata_update` |
| | `rules`, `document`, `forced_transfer`, `minter`, `registry` | the change |
| Rent | `rent_open` | `id`, `token`, `token_id`, `period`, `snapshot_level`, `total`, `deadline` |
| | `rent_share`, `rent_claim` | `id`, `holder`, `amount` |
| | `rent_final`, `rent_cancel`, `rent_reclaim` | `id` (and `receiver`, `amount`) |
| Multisig | `propose`, `approve`, `execute`, `configure` | the proposal or the new signers |
| All | `admin`, `fee`, `treasury`, `paused` | the new setting |

## Before mainnet

- An independent audit of every contract, the multisig included.
- An end-to-end run on Shadownet through the web app and the indexer.
- Counsel's written approval before any property unit is issued: they are securities.
- A decision on who holds the multisig keys, and who can pause trading and how quickly.
