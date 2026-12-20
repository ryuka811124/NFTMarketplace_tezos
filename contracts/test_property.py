"""Scenarios for the registry and the property token. Run: python test_property.py"""

import os
import sys
from pathlib import Path

# Work from this folder; see test_marketplace.py.
os.chdir(Path(__file__).resolve().parent)
sys.path[0] = "."
os.environ.setdefault("SMARTPY_OUTPUT_DIR", "out")

import smartpy as sp  # noqa: E402

from marketplace import marketplace, mtypes  # noqa: E402, F401
from property_token import property_token, ptypes, t  # noqa: E402, F401
from registry import registry, rtypes  # noqa: E402, F401


@sp.module
def receivers():
    balance_response: type = sp.record(
        request=sp.record(owner=sp.address, token_id=sp.nat).layout(("owner", "token_id")), balance=sp.nat
    ).layout(("request", "balance"))

    class BalanceReceiver(sp.Contract):
        def __init__(self):
            self.data.last = sp.cast([], list[balance_response])

        @sp.entrypoint
        def receive(self, answers):
            sp.cast(answers, list[balance_response])
            self.data.last = answers


@sp.add_test()
def test():
    sc = sp.test_scenario("Property")
    sc.h1("Registry and property token")
    admin, kyc, alice, bob, carol, eve = (sp.test_account(n) for n in ("Admin", "Kyc", "Alice", "Bob", "Carol", "Eve"))
    md = sp.scenario_utils.metadata_of_url("ipfs://example")
    sha = sp.bytes("0x" + "ab" * 32)

    sc.h2("Operators write statuses; only the admin appoints them and blocks")
    r = registry.Registry(admin.address, md)
    sc += r
    status = lambda who, tier, expiry=None: [sp.record(address=who.address, tier=tier, expiry=expiry)]  # noqa: E731
    r.set_status(status(alice, 1), _sender=kyc, _valid=False, _exception="NOT_OPERATOR")
    r.set_operator(operator=kyc.address, active=True, _sender=kyc, _valid=False, _exception="NOT_ADMIN")
    r.set_operator(operator=kyc.address, active=True, _sender=admin)
    r.set_status(status(alice, 2) + status(bob, 1, sp.Some(sp.timestamp(1_000))), _sender=kyc, _now=sp.timestamp(10))
    r.set_status(status(carol, 1, sp.Some(sp.timestamp(5))), _sender=kyc, _now=sp.timestamp(10), _valid=False, _exception="EXPIRED")
    r.set_blocked(address=alice.address, blocked=True, _sender=kyc, _valid=False, _exception="NOT_ADMIN")
    allowed = lambda who, tier=1: sp.View(r, "is_allowed")(sp.record(address=who.address, min_tier=tier))  # noqa: E731
    sc.verify(allowed(alice, 2))
    sc.verify(allowed(bob))
    sc.verify(~allowed(bob, 2))
    sc.verify(~allowed(eve))

    sc.h2("Classes and minting")
    p = property_token.PropertyToken(admin.address, r.address, md)
    sc += p
    cls = lambda tier, lock=None, supply=1_000: sp.record(  # noqa: E731
        metadata={"name": sp.scenario_utils.bytes_of_string("Class")}, rules=sp.record(min_tier=tier, locked_until=lock, max_supply=supply)
    )
    p.create_class(cls(1), _sender=alice, _valid=False, _exception="NOT_ADMIN")
    p.create_class(cls(1), _sender=admin)
    p.create_class(cls(2, sp.Some(sp.timestamp(500))), _sender=admin)
    mint = lambda to, token_id, amount: [sp.record(to_=to.address, token_id=token_id, amount=amount)]  # noqa: E731
    at = {"_now": sp.timestamp(20)}
    p.mint(mint(eve, 0, 5), _sender=admin, _valid=False, _exception="RECEIVER_NOT_VERIFIED", **at)
    p.mint(mint(alice, 0, 5), _sender=alice, _valid=False, _exception="NOT_MINTER", **at)
    p.mint(mint(alice, 7, 5), _sender=admin, _valid=False, _exception="FA2_TOKEN_UNDEFINED", **at)
    p.mint(mint(alice, 0, 1_001), _sender=admin, _valid=False, _exception="OVER_SUPPLY", **at)
    p.mint(mint(alice, 0, 600) + mint(alice, 1, 100), _sender=admin, **at)
    p.mint(mint(bob, 1, 1), _sender=admin, _valid=False, _exception="RECEIVER_NOT_VERIFIED", **at)  # tier 1 < 2

    def move(frm, to, token_id, amount, sender=None, **kw):
        p.transfer(
            [sp.record(from_=frm.address, txs=[sp.record(to_=to.address, token_id=token_id, amount=amount)])], _sender=sender or frm, **kw
        )

    sc.h2("Units only move to verified holders")
    move(alice, eve, 0, 10, _valid=False, _exception="RECEIVER_NOT_VERIFIED", **at)
    move(alice, bob, 0, 601, _valid=False, _exception="FA2_INSUFFICIENT_BALANCE", **at)
    move(alice, bob, 0, 100, **at)
    sc.verify(p.data.ledger[(bob.address, 0)] == 100)
    sc.verify(sp.View(p, "get_balance")(sp.record(owner=alice.address, token_id=0)) == 500)
    sc.verify(sp.View(p, "get_total_supply")(0) == 600)

    sc.h2("An expired verification cannot receive, but can still sell")
    late = {"_now": sp.timestamp(1_000)}
    move(alice, bob, 0, 1, _valid=False, _exception="RECEIVER_NOT_VERIFIED", **late)
    move(bob, alice, 0, 10, **late)

    sc.h2("The lock-up holds until its date, then ends")
    r.set_status(status(carol, 2), _sender=kyc, _now=sp.timestamp(1_000))
    move(alice, carol, 1, 10, _now=sp.timestamp(499), _valid=False, _exception="LOCKED_UP")
    move(alice, carol, 1, 10, _now=sp.timestamp(500))

    sc.h2("A blocked holder can neither send nor receive")
    r.set_blocked(address=carol.address, blocked=True, _sender=admin)
    move(carol, alice, 1, 1, _valid=False, _exception="SENDER_BLOCKED", **late)
    move(alice, carol, 1, 1, _valid=False, _exception="RECEIVER_NOT_VERIFIED", **late)
    r.set_blocked(address=carol.address, blocked=False, _sender=admin)

    sc.h2("Operators and allowances")
    move(alice, carol, 0, 5, sender=eve, _valid=False, _exception=("FA2_NOT_OPERATOR", "FA2.1_INSUFFICIENT_ALLOWANCE"), **late)
    approve = lambda action: [sp.record(owner=alice.address, spender=eve.address, token_id=0, action=action)]  # noqa: E731
    p.approve(approve(sp.variant.increase(8)), _sender=eve, _valid=False, _exception="FA2_NOT_OWNER")
    p.approve(approve(sp.variant.increase(8)), _sender=alice)
    move(alice, carol, 0, 5, sender=eve, **late)
    sc.verify(sp.View(p, "get_allowance")(sp.record(owner=alice.address, spender=eve.address, token_id=0)) == 3)
    p.approve(approve(sp.variant.decrease(50)), _sender=alice)
    move(alice, carol, 0, 1, sender=eve, _valid=False, _exception=("FA2_NOT_OPERATOR", "FA2.1_INSUFFICIENT_ALLOWANCE"), **late)
    b = receivers.BalanceReceiver()
    sc += b
    p.balance_of(
        requests=[sp.record(owner=carol.address, token_id=0), sp.record(owner=eve.address, token_id=0)],
        callback=sp.contract(sp.list[receivers.balance_response], b.address, entrypoint="receive").unwrap_some(),
    )
    sc.verify_equal(
        b.data.last,
        [sp.record(request=sp.record(owner=carol.address, token_id=0), balance=5), sp.record(request=sp.record(owner=eve.address, token_id=0), balance=0)],
    )

    sc.h2("Forced transfer: admin only, with a reason, and only to a verified holder")
    force = lambda to, reason=sha, **kw: p.forced_transfer(  # noqa: E731
        from_=bob.address, to_=to.address, token_id=0, amount=90, reason=reason, _now=sp.timestamp(1_000), **kw
    )
    force(carol, _sender=alice, _valid=False, _exception="NOT_ADMIN")
    force(carol, reason=sp.bytes("0x00"), _sender=admin, _valid=False, _exception="REASON_NOT_SHA256")
    force(eve, _sender=admin, _valid=False, _exception="RECEIVER_NOT_VERIFIED")
    force(carol, _sender=admin)
    sc.verify(~p.data.ledger.contains((bob.address, 0)))
    sc.verify(p.data.ledger[(carol.address, 0)] == 95)

    sc.h2("The marketplace trades units without a status of its own, and only between verified holders")
    m = marketplace.Marketplace(admin.address, admin.address, sp.nat(150), md)
    sc += m
    m.set_collection(fa2=p.address, royalty_receiver=admin.address, royalty_bps=50, per_token=False, active=True, _sender=admin)
    p.update_operators([sp.variant.add_operator(sp.record(owner=carol.address, operator=m.address, token_id=0))], _sender=carol)
    m.list_token(fa2=p.address, token_id=0, price=sp.tez(1), amount=95, expiry=None, _sender=carol)
    m.buy([sp.record(listing_id=1, amount=5)], _sender=eve, _amount=sp.tez(5), _valid=False, _exception="RECEIVER_NOT_VERIFIED", **late)
    m.buy([sp.record(listing_id=1, amount=5)], _sender=alice, _amount=sp.tez(5), **late)
    sc.verify(p.data.ledger[(carol.address, 0)] == 90)

    sc.h2("Redemption needs the holder's approval")
    p.redeem(owner=carol.address, token_id=0, amount=90, _sender=admin, _valid=False, _exception="FA2_NOT_OPERATOR")
    p.update_operators([sp.variant.add_operator(sp.record(owner=carol.address, operator=admin.address, token_id=0))], _sender=carol)
    p.redeem(owner=carol.address, token_id=0, amount=90, _sender=admin)
    sc.verify(p.data.supply[0] == 510)

    sc.h2("Documents, pausing and rules")
    p.set_document(name="appraisal-2026", sha256=sp.bytes("0x01"), _sender=admin, _valid=False, _exception="NOT_SHA256")
    p.set_document(name="appraisal-2026", sha256=sha, _sender=admin)
    sc.verify(p.data.documents["appraisal-2026"].sha256 == sha)
    p.set_paused(True, _sender=admin)
    move(alice, carol, 0, 1, _valid=False, _exception="PAUSED", **late)
    p.set_paused(False, _sender=admin)
    p.set_rules(token_id=0, min_tier=3, locked_until=None, _sender=admin)
    move(alice, carol, 0, 1, _valid=False, _exception="RECEIVER_NOT_VERIFIED", **late)
    r.set_status(status(carol, 0), _sender=kyc)
    sc.verify(~allowed(carol))
