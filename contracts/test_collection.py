"""Scenarios for the collection contract. Run: python test_collection.py"""

import os
import sys
from pathlib import Path

# Work from this folder; see test_marketplace.py.
os.chdir(Path(__file__).resolve().parent)
sys.path[0] = "."
os.environ.setdefault("SMARTPY_OUTPUT_DIR", "out")

import smartpy as sp  # noqa: E402

from collection import collection, ctypes, main  # noqa: E402, F401


def info(name):
    return {"name": sp.scenario_utils.bytes_of_string(name)}


def token(to, amount=1, max_supply=1, bps=750, receiver=None, name="Piece"):
    return sp.record(
        metadata=info(name), max_supply=max_supply, royalty_receiver=(receiver or to).address, royalty_bps=bps, to_=to.address, amount=amount
    )


@sp.add_test()
def test():
    sc = sp.test_scenario("Collection")
    sc.h1("Terrastra collections")
    admin, alice, bob, carol = (sp.test_account(n) for n in ("Admin", "Alice", "Bob", "Carol"))
    md = sp.scenario_utils.metadata_of_url("ipfs://example")

    sc.h2("The shared studio: anyone creates, and controls only their own tokens")
    c = collection.Collection(admin.address, md, True)
    sc += c
    c.create([token(alice, name="One of one"), token(alice, amount=2, max_supply=10, bps=1_000, receiver=carol)], _sender=alice)
    c.create([token(bob)], _sender=bob)
    sc.verify(c.data.ledger[(alice.address, 0)] == 1)
    sc.verify(c.data.ledger[(alice.address, 1)] == 2)
    sc.verify(c.data.ledger[(bob.address, 2)] == 1)
    c.create([token(bob, bps=2_501)], _sender=bob, _valid=False, _exception="ROYALTY_TOO_HIGH")
    c.create([token(bob, amount=2, max_supply=1)], _sender=bob, _valid=False, _exception="OVER_SUPPLY")
    c.create([token(bob, amount=0, max_supply=0)], _sender=bob, _valid=False, _exception="ZERO_SUPPLY")

    sc.h2("Royalties are read through a view")
    sc.verify_equal(sp.View(c, "token_royalty")(1), sp.record(receiver=carol.address, bps=1_000))

    sc.h2("Minting stops at max_supply, and burned units do not come back")
    mint = lambda to, token_id, amount: [sp.record(to_=to.address, token_id=token_id, amount=amount)]  # noqa: E731
    c.mint(mint(bob, 1, 3), _sender=bob, _valid=False, _exception="NOT_MINTER")
    c.mint(mint(bob, 1, 3), _sender=alice)
    c.mint(mint(bob, 1, 6), _sender=alice, _valid=False, _exception="OVER_SUPPLY")
    c.mint(mint(bob, 1, 0), _sender=alice, _valid=False, _exception="ZERO_AMOUNT")
    c.mint(mint(bob, 9, 1), _sender=alice, _valid=False, _exception="FA2_TOKEN_UNDEFINED")
    c.burn(token_id=1, amount=4, _sender=bob, _valid=False, _exception="FA2_INSUFFICIENT_BALANCE")
    c.burn(token_id=1, amount=3, _sender=bob)
    sc.verify(c.data.supply[1] == 2)
    sc.verify(~c.data.ledger.contains((bob.address, 1)))
    c.mint(mint(bob, 1, 6), _sender=alice, _valid=False, _exception="OVER_SUPPLY")
    c.mint(mint(bob, 1, 5), _sender=alice)

    sc.h2("A creator can appoint a minter for their tokens only")
    c.set_minter(minter=carol.address, allowed=True, _sender=bob)
    c.mint(mint(carol, 1, 1), _sender=carol, _valid=False, _exception="NOT_MINTER")
    c.create([token(bob, amount=0, max_supply=5)], _sender=bob)  # token 3
    c.mint(mint(carol, 3, 1), _sender=carol)
    c.set_minter(minter=carol.address, allowed=False, _sender=bob)
    c.mint(mint(carol, 3, 1), _sender=carol, _valid=False, _exception="NOT_MINTER")

    sc.h2("Metadata changes until frozen")
    c.set_token_metadata(token_id=0, metadata=info("Renamed"), _sender=bob, _valid=False, _exception="NOT_CREATOR")
    c.set_token_metadata(token_id=0, metadata=info("Renamed"), _sender=alice)
    c.freeze([0], _sender=bob, _valid=False, _exception="NOT_CREATOR")
    c.freeze([0], _sender=alice)
    c.set_token_metadata(token_id=0, metadata=info("Again"), _sender=alice, _valid=False, _exception="METADATA_FROZEN")
    sc.verify_equal(c.data.token_metadata[0].token_info, info("Renamed"))

    sc.h2("FA2 transfers need the owner or an operator")
    tx = lambda frm, to: [sp.record(from_=frm.address, txs=[sp.record(to_=to.address, token_id=0, amount=1)])]  # noqa: E731
    c.transfer(tx(alice, bob), _sender=carol, _valid=False, _exception="FA2_NOT_OPERATOR")
    c.update_operators([sp.variant.add_operator(sp.record(owner=alice.address, operator=carol.address, token_id=0))], _sender=alice)
    c.transfer(tx(alice, bob), _sender=carol)
    sc.verify(c.data.ledger[(bob.address, 0)] == 1)

    sc.h2("A curated collection: only the admin creates")
    curated = collection.Collection(admin.address, md, False)
    sc += curated
    curated.create([token(alice)], _sender=alice, _valid=False, _exception="NOT_ADMIN")
    curated.create([token(alice)], _sender=admin)
    curated.propose_admin(bob.address, _sender=alice, _valid=False, _exception="NOT_ADMIN")
    curated.propose_admin(bob.address, _sender=admin)
    curated.accept_admin(_sender=carol, _valid=False, _exception="NOT_PENDING_ADMIN")
    curated.accept_admin(_sender=bob)
    curated.create([token(alice)], _sender=admin, _valid=False, _exception="NOT_ADMIN")
