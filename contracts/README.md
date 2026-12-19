# Contracts

Tezos smart contracts for Terrastra, written in [SmartPy](https://smartpy.io).

| File | What it is |
| --- | --- |
| `marketplace.py` | The marketplace: fixed-price listings, cart purchases, item and collection offers, with royalties and the fee paid in the same operation as the sale. |
| `test_marketplace.py` | Scenarios for the marketplace, run against SmartPy's FA2 library contracts. |
| `build.py` | Compiles the marketplace to Michelson and Micheline JSON for origination. |

## Set up

SmartPy runs on Linux and macOS. These contracts are tested with Python 3.12 and SmartPy 0.25.3.

```sh
cd contracts
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

## Test

```sh
.venv/bin/python test_marketplace.py
```

The run exits with an error if any scenario fails. SmartPy writes each step's log and the compiled
contracts to `out/` (ignored by git); `out/Marketplace/log.txt` shows every call and its result.

## Build for origination

```sh
.venv/bin/python build.py <admin> <treasury> [fee_bps] [metadata_url]
```

This writes `build/marketplace.tz` and `build/marketplace_storage.tz` (for `octez-client originate`),
and the same as Micheline JSON in `build/marketplace.json` and `build/marketplace_storage.json` (for
Taquito's `originate`). `fee_bps` defaults to 150 (1.5 %); the contract caps it at 1,000.

The admin should be a multisig. After origination, the admin registers each collection with
`set_collection` (royalty receiver and rate, at most 25 %) before it can be listed or bid on.

## How trading works

- **Listings do not hold the token.** The seller adds the marketplace as an operator on the FA2
  contract (`update_operators`) and calls `list_token`. If the seller later revokes that approval or
  moves the token, buying fails cleanly and nobody loses tez.
- **`buy` takes a list** of `(listing_id, amount)`, so a cart or a sweep is one operation. The tez
  sent must equal the total exactly. Editions can be bought in part; the rest stays listed.
- **Offers hold their tez** in the contract. `token_id = None` makes a collection offer that any
  token of the collection can fill. A bidder can always take an offer back with `cancel_offer`,
  even while the marketplace is paused or after the offer expires.
- **Payouts**: the royalty goes to the collection's receiver, the fee to the treasury, and the rest
  to the seller, all in the same operation. Nothing stays in the contract except open offers.
- **Admin**: `set_fee`, `set_treasury`, `set_paused` (stops new listings, purchases, offers and accepting offers) and a
  two-step handover (`propose_admin`, then `accept_admin` from the new address).

## Events and the indexer

Every state change emits an event, which the API's indexer reads through TzKT
(`apps/api/src/indexer/indexer.ts`). Set `INDEXER_MARKETPLACE` in `apps/api/.env` to the originated
address. Keep the tags and field names below in step with the indexer.

| Tag | Fields |
| --- | --- |
| `list` | `listing_id`, `fa2`, `token_id`, `seller`, `price` (per unit), `amount`, `expiry` |
| `cancel` | `listing_id` |
| `buy` | `listing_id`, `buyer`, `amount`, `price` (per unit) |
| `offer` | `offer_id`, `fa2`, `token_id` (none for a collection offer), `bidder`, `price`, `expiry` |
| `cancel_offer` | `offer_id` |
| `accept_offer` | `offer_id`, `seller`, `token_id` |
| `collection`, `fee`, `treasury`, `paused`, `admin` | the new setting |

## Before mainnet

- An independent audit of the marketplace.
- Origination on Shadownet with the real collection contracts, and an end-to-end run through the web
  app and the indexer.
- A multisig admin, and a plan for who can pause the marketplace and how quickly.
