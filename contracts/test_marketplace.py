"""Scenarios for the Terrastra marketplace. Run: python test_marketplace.py

SmartPy writes each scenario's log and compiled Michelson to out/.
"""

import os
import sys
from pathlib import Path

# SmartPy writes module paths unquoted into its own format, so a path with a
# space in it breaks the import: work from this folder and load the modules
# by a relative path. Its engine starts on import, so do this first.
os.chdir(Path(__file__).resolve().parent)
sys.path[0] = "."
os.environ.setdefault("SMARTPY_OUTPUT_DIR", "out")

import smartpy as sp  # noqa: E402
from smartpy.templates import fa2_lib as fa2  # noqa: E402

from collection import collection, ctypes  # noqa: E402, F401
from marketplace import marketplace, mtypes  # noqa: E402, F401  (mtypes is imported by marketplace)

main = fa2.main


@sp.module
def testing():
    import main

    class TestNft(main.Admin, main.Nft, main.MintNft, main.OnchainviewBalanceOf):
        def __init__(self, administrator, metadata, ledger, token_metadata):
            main.OnchainviewBalanceOf.__init__(self)
            main.MintNft.__init__(self)
            main.Nft.__init__(self, metadata, ledger, token_metadata)
            main.Admin.__init__(self, administrator)

    class TestEditions(main.Admin, main.Fungible, main.OnchainviewBalanceOf):
        def __init__(self, administrator, metadata, ledger, token_metadata):
            main.OnchainviewBalanceOf.__init__(self)
            main.Fungible.__init__(self, metadata, ledger, token_metadata)
            main.Admin.__init__(self, administrator)

    class Receiver(sp.Contract):
        """Stands in for the treasury and the creator so balances can be checked."""

        def __init__(self):
            pass

        @sp.entrypoint
        def default(self):
            pass


@sp.add_test()
def test():
    sc = sp.test_scenario("Marketplace")
    sc.h1("Terrastra marketplace")

    admin = sp.test_account("Admin")
    alice = sp.test_account("Alice")
    bob = sp.test_account("Bob")
    carol = sp.test_account("Carol")

    md = sp.scenario_utils.metadata_of_url("ipfs://example")
    token_md = [fa2.make_metadata(name=f"Piece {i}", decimals=0, symbol="TRS") for i in range(3)]
    nft = testing.TestNft(admin.address, md, {0: alice.address, 1: alice.address, 2: bob.address}, token_md)
    sc += nft
    treasury = testing.Receiver()
    sc += treasury
    creator = testing.Receiver()
    sc += creator
    m = marketplace.Marketplace(admin.address, treasury.address, sp.nat(150), md)
    sc += m

    def operator(owner, token_id, add=True):
        perm = sp.record(owner=owner.address, operator=m.address, token_id=token_id)
        nft.update_operators([sp.variant.add_operator(perm) if add else sp.variant.remove_operator(perm)], _sender=owner)

    def list_token(seller, token_id, price, amount=1, expiry=None, **kw):
        m.list_token(fa2=nft.address, token_id=token_id, price=price, amount=amount, expiry=expiry, _sender=seller, **kw)

    def buy(buyer, purchases, amount, **kw):
        m.buy([sp.record(listing_id=i, amount=n) for i, n in purchases], _sender=buyer, _amount=amount, **kw)

    sc.h2("Collections must be registered by the admin")
    list_token(alice, 0, sp.tez(10), _valid=False, _exception="UNKNOWN_COLLECTION")
    m.set_collection(fa2=nft.address, royalty_receiver=creator.address, royalty_bps=500, per_token=False, active=True, _sender=alice, _valid=False, _exception="NOT_ADMIN")
    m.set_collection(fa2=nft.address, royalty_receiver=creator.address, royalty_bps=2_501, per_token=False, active=True, _sender=admin, _valid=False, _exception="ROYALTY_TOO_HIGH")
    m.set_fee(1_001, _sender=admin, _valid=False, _exception="FEE_TOO_HIGH")
    m.set_collection(fa2=nft.address, royalty_receiver=creator.address, royalty_bps=500, per_token=False, active=True, _sender=admin)

    sc.h2("A sale pays the royalty, the fee and the seller in one operation")
    list_token(alice, 0, sp.tez(0), _valid=False, _exception="ZERO_PRICE")
    list_token(alice, 0, sp.tez(10))  # listing 1
    sc.verify(m.data.next_listing_id == 2)
    buy(bob, [(1, 1)], sp.tez(10), _valid=False, _exception="FA2_NOT_OPERATOR")  # not approved yet
    operator(alice, 0)
    buy(bob, [(1, 1)], sp.tez(9), _valid=False, _exception="WRONG_AMOUNT")
    buy(alice, [(1, 1)], sp.tez(10), _valid=False, _exception="OWN_LISTING")
    buy(bob, [(1, 1)], sp.tez(10))
    sc.verify(nft.data.ledger[0] == bob.address)
    sc.verify(~m.data.listings.contains(1))
    sc.verify(treasury.balance == sp.mutez(150_000))  # 1.5 % of 10 tez
    sc.verify(creator.balance == sp.mutez(500_000))  # 5 %
    sc.verify(m.balance == sp.tez(0))  # nothing stays in the marketplace
    buy(bob, [(1, 1)], sp.tez(10), _valid=False, _exception="NO_LISTING")

    sc.h2("A revoked approval makes the listing unbuyable, not the buyer's tez lost")
    list_token(alice, 1, sp.tez(4))  # listing 2
    buy(carol, [(2, 1)], sp.tez(4), _valid=False, _exception="FA2_NOT_OPERATOR")
    operator(alice, 1)

    sc.h2("A cart buys several listings at once")
    operator(bob, 2)
    list_token(bob, 2, sp.tez(6))  # listing 3
    buy(carol, [(2, 1), (3, 1)], sp.tez(9), _valid=False, _exception="WRONG_AMOUNT")
    buy(carol, [(2, 1), (3, 1)], sp.tez(10))
    sc.verify(nft.data.ledger[1] == carol.address)
    sc.verify(nft.data.ledger[2] == carol.address)
    sc.verify(treasury.balance == sp.mutez(300_000))
    sc.verify(m.balance == sp.tez(0))

    sc.h2("Expiry and cancelling")
    list_token(bob, 0, sp.tez(5), expiry=sp.Some(sp.timestamp(100)), _now=sp.timestamp(200), _valid=False, _exception="EXPIRED")
    list_token(bob, 0, sp.tez(5), expiry=sp.Some(sp.timestamp(300)), _now=sp.timestamp(200))  # listing 4
    operator(bob, 0)
    buy(carol, [(4, 1)], sp.tez(5), _now=sp.timestamp(301), _valid=False, _exception="EXPIRED")
    m.cancel(4, _sender=carol, _valid=False, _exception="NOT_SELLER")
    m.cancel(4, _sender=bob)
    sc.verify(~m.data.listings.contains(4))

    sc.h2("Item offers hold the bid until accepted")
    m.offer(fa2=nft.address, token_id=sp.Some(0), token_ids=set(), criteria="", expiry=None, _sender=carol, _amount=sp.tez(3))  # offer 1
    sc.verify(m.balance == sp.tez(3))
    m.accept_offer(offer_id=1, token_id=1, _sender=bob, _valid=False, _exception="WRONG_TOKEN")
    m.accept_offer(offer_id=1, token_id=0, _sender=carol, _valid=False, _exception="OWN_OFFER")
    m.accept_offer(offer_id=1, token_id=0, _sender=bob)
    sc.verify(nft.data.ledger[0] == carol.address)
    sc.verify(m.balance == sp.tez(0))
    sc.verify(creator.balance == sp.mutez(1_150_000))  # 0.5 + 0.5 + 0.15

    sc.h2("Collection offers take any token of the collection")
    m.offer(fa2=nft.address, token_id=None, token_ids=set(), criteria="", expiry=None, _sender=alice, _amount=sp.tez(2))  # offer 2
    operator(carol, 2)
    m.accept_offer(offer_id=2, token_id=2, _sender=carol)
    sc.verify(nft.data.ledger[2] == alice.address)

    sc.h2("Trait offers take any of the named tokens, and only those")
    trait = dict(fa2=nft.address, token_id=None, token_ids={0, 2}, criteria="Material: Jade", expiry=None)
    m.offer(**{**trait, "token_id": sp.Some(0)}, _sender=carol, _amount=sp.tez(1), _valid=False, _exception="ONE_TARGET")
    m.offer(**{**trait, "token_ids": set(range(501))}, _sender=carol, _amount=sp.tez(1), _valid=False, _exception="TOO_MANY_TOKENS")
    m.offer(**trait, _sender=bob, _amount=sp.tez(1))  # offer 3
    operator(carol, 1)
    m.accept_offer(offer_id=3, token_id=1, _sender=carol, _valid=False, _exception="WRONG_TOKEN")
    operator(alice, 2)
    m.accept_offer(offer_id=3, token_id=2, _sender=alice)
    sc.verify(nft.data.ledger[2] == bob.address)

    sc.h2("A bidder can always take an offer back")
    m.offer(fa2=nft.address, token_id=sp.Some(1), token_ids=set(), criteria="", expiry=None, _sender=bob, _amount=sp.tez(1))  # offer 4
    m.offer(fa2=nft.address, token_id=sp.Some(1), token_ids=set(), criteria="", expiry=None, _sender=bob, _amount=sp.tez(0), _valid=False, _exception="ZERO_PRICE")
    m.cancel_offer(4, _sender=carol, _valid=False, _exception="NOT_BIDDER")
    m.set_paused(True, _sender=admin)
    m.cancel_offer(4, _sender=bob)  # works while paused
    sc.verify(m.balance == sp.tez(0))

    sc.h2("Pausing stops new trades")
    list_token(carol, 1, sp.tez(1), _valid=False, _exception="PAUSED")
    m.offer(fa2=nft.address, token_id=None, token_ids=set(), criteria="", expiry=None, _sender=bob, _amount=sp.tez(1), _valid=False, _exception="PAUSED")
    m.set_paused(False, _sender=bob, _valid=False, _exception="NOT_ADMIN")
    m.set_paused(False, _sender=admin)

    sc.h2("Inactive collections cannot trade")
    m.set_collection(fa2=nft.address, royalty_receiver=creator.address, royalty_bps=500, per_token=False, active=False, _sender=admin)
    list_token(carol, 1, sp.tez(1), _valid=False, _exception="COLLECTION_INACTIVE")
    m.set_collection(fa2=nft.address, royalty_receiver=creator.address, royalty_bps=500, per_token=False, active=True, _sender=admin)

    sc.h2("Expired offers can be taken back but not accepted")
    m.offer(fa2=nft.address, token_id=sp.Some(1), token_ids=set(), criteria="", expiry=sp.Some(sp.timestamp(1_000)), _sender=bob, _amount=sp.tez(2), _now=sp.timestamp(500))  # offer 5
    m.accept_offer(offer_id=5, token_id=1, _sender=carol, _now=sp.timestamp(1_000), _valid=False, _exception="EXPIRED")
    m.cancel_offer(5, _sender=bob, _now=sp.timestamp(1_000))
    sc.verify(m.balance == sp.tez(0))

    sc.h2("Editions sell in part, and the listing keeps the rest")
    editions = testing.TestEditions(admin.address, md, {(alice.address, 0): 5}, [token_md[0]])
    sc += editions
    m.set_collection(fa2=editions.address, royalty_receiver=creator.address, royalty_bps=0, per_token=False, active=True, _sender=admin)
    ed_perm = sp.record(owner=alice.address, operator=m.address, token_id=0)
    editions.update_operators([sp.variant.add_operator(ed_perm)], _sender=alice)
    m.list_token(fa2=editions.address, token_id=0, price=sp.tez(1), amount=5, expiry=None, _sender=alice)  # listing 5
    buy(bob, [(5, 2)], sp.tez(2))
    sc.verify(m.data.listings[5].amount == 3)
    sc.verify(editions.data.ledger[(bob.address, 0)] == 2)
    buy(bob, [(5, 4)], sp.tez(4), _valid=False, _exception="NOT_ENOUGH_UNITS")
    buy(bob, [(5, 0)], sp.tez(0), _valid=False, _exception="ZERO_AMOUNT")
    buy(bob, [(5, 3)], sp.tez(3))
    sc.verify(~m.data.listings.contains(5))
    sc.verify(editions.data.ledger[(alice.address, 0)] == 0)
    sc.verify(m.balance == sp.tez(0))

    sc.h2("In a shared collection each creator's royalty is paid, whatever the collection's default")
    studio = collection.Collection(admin.address, md, True)
    sc += studio
    dave = testing.Receiver()
    sc += dave
    studio.create(
        [sp.record(metadata={}, max_supply=1, royalty_receiver=dave.address, royalty_bps=1_000, to_=alice.address, amount=1)], _sender=alice
    )
    m.set_collection(fa2=studio.address, royalty_receiver=creator.address, royalty_bps=500, per_token=True, active=True, _sender=admin)
    studio.update_operators([sp.variant.add_operator(sp.record(owner=alice.address, operator=m.address, token_id=0))], _sender=alice)
    before = sc.compute(creator.balance)
    m.list_token(fa2=studio.address, token_id=0, price=sp.tez(10), amount=1, expiry=None, _sender=alice)  # listing 6
    buy(bob, [(6, 1)], sp.tez(10))
    sc.verify(dave.balance == sp.tez(1))
    sc.verify(creator.balance == before)
    sc.verify(m.balance == sp.tez(0))

    sc.h2("The admin hands over in two steps")
    m.accept_admin(_sender=carol, _valid=False, _exception="NOT_PENDING_ADMIN")
    m.propose_admin(carol.address, _sender=admin)
    m.accept_admin(_sender=carol)
    sc.verify(m.data.admin == carol.address)
    m.set_fee(100, _sender=admin, _valid=False, _exception="NOT_ADMIN")
    m.set_fee(100, _sender=carol)
