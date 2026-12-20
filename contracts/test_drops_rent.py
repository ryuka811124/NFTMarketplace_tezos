"""Scenarios for drops, rent and the multisig. Run: python test_drops_rent.py"""

import os
import sys
from pathlib import Path

# Work from this folder; see test_marketplace.py.
os.chdir(Path(__file__).resolve().parent)
sys.path[0] = "."
os.environ.setdefault("SMARTPY_OUTPUT_DIR", "out")

import smartpy as sp  # noqa: E402

from collection import collection, ctypes, main  # noqa: E402, F401
from drops import drops, dtypes  # noqa: E402, F401
from multisig import msig_types, multisig  # noqa: E402, F401
from property_token import property_token, ptypes, t  # noqa: E402, F401
from registry import registry, rtypes  # noqa: E402, F401
from rent import rent, rent_types  # noqa: E402, F401


@sp.module
def wallets():
    class Receiver(sp.Contract):
        def __init__(self):
            pass

        @sp.entrypoint
        def default(self):
            pass


@sp.module
def actions():
    @sp.effects(with_operations=True)
    def set_fee(params: sp.pair[sp.address, sp.unit]):
        """What a signer would propose: call set_fee(100) on the drops contract."""
        target = sp.fst(params)
        sp.transfer(sp.nat(100), sp.mutez(0), sp.contract(sp.nat, target, entrypoint="set_fee").unwrap_some())

    @sp.effects(with_operations=True)
    def configure(params: sp.pair[sp.pair[sp.address, sp.address], sp.unit]):
        (target, signer) = sp.fst(params)
        kind = sp.contract(sp.record(signers=sp.set[sp.address], threshold=sp.nat), target, entrypoint="configure").unwrap_some()
        sp.transfer(sp.record(signers={signer}, threshold=sp.nat(1)), sp.mutez(0), kind)


MD = sp.scenario_utils.metadata_of_url("ipfs://example")


@sp.add_test()
def test_drops():
    sc = sp.test_scenario("Drops", dtypes)
    admin, artist, alice, bob = (sp.test_account(n) for n in ("Admin", "Artist", "Alice", "Bob"))
    treasury = wallets.Receiver()
    sc += treasury
    payee = wallets.Receiver()
    sc += payee
    c = collection.Collection(admin.address, MD, True)
    sc += c
    d = drops.Drops(admin.address, treasury.address, sp.nat(250), MD)
    sc += d

    new = lambda supply: sp.record(  # noqa: E731
        metadata={}, max_supply=supply, royalty_receiver=artist.address, royalty_bps=500, to_=artist.address, amount=0
    )
    c.create([new(5)] + [new(1) for _ in range(3)], _sender=artist)  # token 0 is an edition; 1, 2 and 3 are one-offs

    def config(**kw):
        base = dict(
            fa2=c.address, token_id=0, serial=False, price=sp.tez(2), supply=5, per_wallet=2,
            start=sp.timestamp(100), end=sp.Some(sp.timestamp(200)), receiver=payee.address, guard=None,
        )
        return sp.record(**{**base, **kw})

    def mint(who, amount, tez, drop_id=1, now=150, permit=None, **kw):
        d.mint(drop_id=drop_id, amount=amount, permit=permit, _sender=who, _amount=sp.tez(tez), _now=sp.timestamp(now), **kw)

    sc.h2("Only the admin configures, and only sane settings")
    d.configure_drop(drop_id=None, config=config(), _sender=artist, _valid=False, _exception="NOT_ADMIN")
    d.configure_drop(drop_id=None, config=config(supply=0), _sender=admin, _valid=False, _exception="ZERO_SUPPLY")
    d.configure_drop(drop_id=None, config=config(per_wallet=0), _sender=admin, _valid=False, _exception="ZERO_PER_WALLET")
    d.configure_drop(drop_id=None, config=config(end=sp.Some(sp.timestamp(100))), _sender=admin, _valid=False, _exception="ENDS_BEFORE_START")
    d.configure_drop(drop_id=sp.Some(1), config=config(), _sender=admin, _valid=False, _exception="NO_DROP")
    d.configure_drop(drop_id=None, config=config(supply=4), _sender=admin)  # drop 1
    d.configure_drop(drop_id=sp.Some(1), config=config(), _sender=admin)

    sc.h2("Nobody can mint until the creator appoints the drops contract")
    mint(alice, 1, 2, _valid=False, _exception="NOT_MINTER")
    c.set_minter(minter=d.address, allowed=True, _sender=artist)

    sc.h2("Time window, price, wallet limit and supply")
    mint(alice, 1, 2, now=99, _valid=False, _exception="NOT_STARTED")
    mint(alice, 1, 2, now=200, _valid=False, _exception="ENDED")
    mint(alice, 1, 1, _valid=False, _exception="WRONG_AMOUNT")
    mint(alice, 0, 0, _valid=False, _exception="ZERO_AMOUNT")
    mint(alice, 3, 6, _valid=False, _exception="WALLET_LIMIT")
    mint(alice, 2, 4)
    mint(alice, 1, 2, _valid=False, _exception="WALLET_LIMIT")
    sc.verify(c.data.ledger[(alice.address, 0)] == 2)
    sc.verify(treasury.balance == sp.mutez(100_000))  # 2.5 % of 4 tez
    sc.verify(payee.balance == sp.mutez(3_900_000))
    sc.verify(d.balance == sp.tez(0))
    d.configure_drop(drop_id=sp.Some(1), config=config(), _sender=admin, _valid=False, _exception="ALREADY_SELLING")
    mint(bob, 2, 4)
    mint(artist, 2, 4, _valid=False, _exception="SOLD_OUT")
    d.set_active(drop_id=1, active=False, _sender=admin)
    mint(artist, 1, 2, _valid=False, _exception="DROP_STOPPED")

    sc.h2("A serial drop hands out consecutive one-offs")
    d.configure_drop(drop_id=None, config=config(token_id=1, serial=True, supply=3, per_wallet=3, end=None), _sender=admin)  # drop 2
    mint(bob, 1, 2, drop_id=2)
    mint(alice, 2, 4, drop_id=2, now=10_000)
    sc.verify(c.data.ledger[(bob.address, 1)] == 1)
    sc.verify(c.data.ledger[(alice.address, 2)] == 1)
    sc.verify(c.data.ledger[(alice.address, 3)] == 1)

    sc.h2("A free drop works too")
    c.create([new(1)], _sender=artist)  # token 4
    d.configure_drop(drop_id=None, config=config(token_id=4, supply=1, price=sp.tez(0)), _sender=admin)  # drop 3
    mint(bob, 1, 0, drop_id=3)

    sc.h2("A guarded drop needs a permit, for that buyer, drop, contract and time")
    guard, other = sp.test_account("Guard"), sp.test_account("Other")
    c.create([new(10)], _sender=artist)  # token 5
    for _ in range(2):  # drops 4 and 5
        d.configure_drop(drop_id=None, config=config(token_id=5, supply=5, guard=sp.Some(guard.public_key)), _sender=admin)
    chain = sp.chain_id_cst("0x9caecab9")

    def permit(buyer=alice, drop_id=4, expiry=160, contract=None, key=guard):
        signed = sp.record(contract=d.address if contract is None else contract, chain=chain, drop_id=drop_id, buyer=buyer.address, expiry=sp.timestamp(expiry))
        bytes_ = sp.pack(sp.set_type_expr(signed, dtypes.permitted))
        return sp.Some(sp.record(expiry=sp.timestamp(expiry), signature=sp.make_signature(key.secret_key, bytes_)))

    def guarded(**kw):
        mint(alice, 1, 2, drop_id=4, _chain_id=chain, **kw)

    guarded(_valid=False, _exception="PERMIT_NEEDED")
    guarded(permit=permit(expiry=150), _valid=False, _exception="PERMIT_EXPIRED")
    for bad in (permit(buyer=bob), permit(drop_id=5), permit(contract=c.address), permit(key=other)):
        guarded(permit=bad, _valid=False, _exception="BAD_PERMIT")
    guarded(permit=permit())
    guarded(permit=permit())  # it lasts until it expires, within the limit per wallet
    guarded(permit=permit(), _valid=False, _exception="WALLET_LIMIT")

    sc.h2("Property units sell only to verified wallets")
    r = registry.Registry(admin.address, MD)
    sc += r
    p = property_token.PropertyToken(admin.address, r.address, MD)
    sc += p
    p.create_class(sp.record(metadata={}, rules=sp.record(min_tier=1, locked_until=sp.Some(sp.timestamp(9_999)), max_supply=100)), _sender=admin)
    p.set_minter(minter=d.address, active=True, _sender=admin)
    d.configure_drop(drop_id=None, config=config(fa2=p.address, supply=100, per_wallet=50), _sender=admin)  # drop 6
    mint(alice, 10, 20, drop_id=6, _valid=False, _exception="RECEIVER_NOT_VERIFIED")
    r.set_status([sp.record(address=alice.address, tier=1, expiry=None)], _sender=admin)
    mint(alice, 10, 20, drop_id=6)
    sc.verify(p.data.ledger[(alice.address, 0)] == 10)


@sp.add_test()
def test_rent():
    sc = sp.test_scenario("Rent")
    admin, operator, alice, bob = (sp.test_account(n) for n in ("Admin", "Operator", "Alice", "Bob"))
    holder = wallets.Receiver()
    sc += holder
    token = sp.address("KT1TezoooozzSmartPyzzSTATiCzzzwwBFA1")
    c = rent.Rent(admin.address, MD)
    sc += c
    year = 365 * 86_400

    def open_(tez, sender=operator, deadline=year, level=5, **kw):
        c.open(
            token=token, token_id=0, period="2026-11", snapshot_level=level, deadline=sp.timestamp(deadline),
            _sender=sender, _amount=sp.tez(tez), _now=sp.timestamp(0), _level=10, **kw,
        )

    share = lambda to, mutez: sp.record(holder=to, amount=sp.mutez(mutez))  # noqa: E731

    sc.h2("Opening")
    open_(10, _valid=False, _exception="NOT_OPERATOR")
    c.set_operator(operator=operator.address, active=True, _sender=admin)
    open_(0, _valid=False, _exception="ZERO_AMOUNT")
    open_(10, level=11, _valid=False, _exception="FUTURE_SNAPSHOT")
    open_(10, deadline=year - 1, _valid=False, _exception="DEADLINE_TOO_SOON")
    open_(10)  # distribution 1

    sc.h2("Shares must add up before anyone can claim")
    c.allocate(id=1, shares=[share(holder.address, 4_000_000)], _sender=alice, _valid=False, _exception="NOT_OPERATOR")
    c.allocate(id=1, shares=[share(holder.address, 4_000_000), share(alice.address, 7_000_000)], _sender=operator, _valid=False, _exception="OVER_TOTAL")
    c.allocate(id=1, shares=[share(holder.address, 4_000_000), share(alice.address, 5_000_000)], _sender=operator)
    c.finalize(1, _sender=operator, _valid=False, _exception="NOT_FULLY_ALLOCATED")
    c.claim(holder=holder.address, ids=[1], _sender=bob, _valid=False, _exception="NOT_FINAL")
    c.allocate(id=1, shares=[share(alice.address, 6_000_000)], _sender=operator)  # replaces the 5 tez
    c.finalize(1, _sender=operator)
    c.allocate(id=1, shares=[share(bob.address, 1)], _sender=operator, _valid=False, _exception="FINAL")
    c.cancel(1, _sender=operator, _valid=False, _exception="FINAL")

    sc.h2("A holder collects several distributions at once, and only once")
    open_(1)  # distribution 2
    c.allocate(id=2, shares=[share(holder.address, 1_000_000)], _sender=operator)
    c.finalize(2, _sender=operator)
    c.claim(holder=holder.address, ids=[1, 2], _sender=bob)  # bob pays the gas; the holder gets the tez
    sc.verify(holder.balance == sp.tez(5))
    c.claim(holder=holder.address, ids=[1], _sender=bob, _valid=False, _exception="NOTHING_TO_CLAIM")
    c.claim(holder=bob.address, ids=[1], _sender=bob, _valid=False, _exception="NOTHING_TO_CLAIM")
    c.claim(holder=alice.address, ids=[], _sender=alice, _valid=False, _exception="NOTHING_TO_CLAIM")

    sc.h2("What nobody collects goes back after the deadline")
    c.reclaim(id=1, receiver=admin.address, _sender=admin, _now=sp.timestamp(year - 1), _valid=False, _exception="BEFORE_DEADLINE")
    c.reclaim(id=1, receiver=holder.address, _sender=admin, _now=sp.timestamp(year))
    sc.verify(holder.balance == sp.tez(11))
    sc.verify(c.balance == sp.tez(0))
    c.claim(holder=alice.address, ids=[1], _sender=alice, _valid=False, _exception="NO_DISTRIBUTION")

    sc.h2("An unfinished distribution can be refunded")
    open_(3)  # distribution 3
    c.cancel(3, _sender=operator)
    sc.verify(c.balance == sp.tez(0))


@sp.add_test()
def test_multisig():
    sc = sp.test_scenario("Multisig")
    a, b, c_, eve = (sp.test_account(n) for n in ("A", "B", "C", "Eve"))
    m = multisig.Multisig({a.address, b.address, c_.address}, sp.nat(2), MD)
    sc += m
    d = drops.Drops(m.address, a.address, sp.nat(250), MD)
    sc += d
    set_fee = actions.set_fee.apply(d.address)
    solo = actions.configure.apply((m.address, a.address))

    sc.h2("Two of three signers move the drops contract")
    m.propose(action=set_fee, note="Lower the fee to 1 %", _sender=eve, _valid=False, _exception="NOT_SIGNER")
    m.propose(action=set_fee, note="Lower the fee to 1 %", _sender=a)
    m.execute(1, _sender=a, _valid=False, _exception="NOT_ENOUGH_APPROVALS")
    m.approve(id=1, approved=True, _sender=a)  # a second approval by the same signer does not count
    m.execute(1, _sender=a, _valid=False, _exception="NOT_ENOUGH_APPROVALS")
    m.approve(id=1, approved=True, _sender=eve, _valid=False, _exception="NOT_SIGNER")
    m.approve(id=1, approved=True, _sender=b)
    m.execute(1, _sender=c_)
    sc.verify(d.data.fee_bps == 100)
    m.execute(1, _sender=c_, _valid=False, _exception="NO_PROPOSAL")

    sc.h2("Approvals can be taken back, and proposals expire")
    m.propose(action=set_fee, note="Again", _sender=a, _now=sp.timestamp(0))
    m.approve(id=2, approved=True, _sender=b)
    m.approve(id=2, approved=False, _sender=b)
    m.execute(2, _sender=a, _valid=False, _exception="NOT_ENOUGH_APPROVALS")
    m.approve(id=2, approved=True, _sender=b)
    m.execute(2, _sender=a, _now=sp.timestamp(14 * 86_400), _valid=False, _exception="EXPIRED")

    sc.h2("Changing signers needs a proposal and voids the open ones")
    m.configure(signers={a.address}, threshold=1, _sender=a, _valid=False, _exception="ONLY_BY_PROPOSAL")
    m.propose(action=solo, note="Only A signs", _sender=a, _now=sp.timestamp(0))
    m.approve(id=3, approved=True, _sender=b)
    m.execute(3, _sender=b)
    sc.verify(m.data.threshold == 1)
    m.execute(2, _sender=a, _valid=False, _exception="NO_PROPOSAL")
    m.propose(action=set_fee, note="B is gone", _sender=b, _valid=False, _exception="NOT_SIGNER")
