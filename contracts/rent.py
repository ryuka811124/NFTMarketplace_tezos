"""Rent distribution, collected by the holders (pull, not push).

For each payout an operator:

1. `open`s a distribution with the tez to share out. It names the property
   token and the level at which holdings were counted.
2. `allocate`s each holder's share, in as many batches as needed. The shares
   are worked out off-chain from the holdings at that level; since the level,
   the token and every share are public, anyone can check them.
3. `finalize`s it. This fails unless the shares add up to exactly the tez sent,
   and nothing can change afterwards.

Holders then `claim`, for any number of distributions at once. Anyone may
trigger a claim for a holder, but the tez only ever goes to that holder.
Until it is finalized, a distribution can be `cancel`led and refunded. Shares
not collected by the deadline can be returned to the property's account.
"""

import smartpy as sp


@sp.module
def rent_types():
    distribution: type = sp.record(
        token=sp.address,
        token_id=sp.nat,
        period=sp.string,
        snapshot_level=sp.nat,
        payer=sp.address,
        total=sp.mutez,
        allocated=sp.mutez,
        claimed=sp.mutez,
        deadline=sp.timestamp,
        final=sp.bool,
    )
    share: type = sp.record(holder=sp.address, amount=sp.mutez)


@sp.module
def rent():
    import rent_types

    class Rent(sp.Contract):
        def __init__(self, admin, metadata):
            self.data.admin = admin
            self.data.pending_admin = sp.cast(None, sp.option[sp.address])
            self.data.operators = sp.cast(set(), sp.set[sp.address])
            self.data.next_id = sp.nat(1)
            self.data.distributions = sp.cast(sp.big_map(), sp.big_map[sp.nat, rent_types.distribution])
            self.data.shares = sp.cast(sp.big_map(), sp.big_map[sp.pair[sp.nat, sp.address], sp.mutez])
            self.data.metadata = metadata

        @sp.private(with_storage="read-only")
        def only_admin(self):
            assert sp.sender == self.data.admin, "NOT_ADMIN"

        @sp.private(with_storage="read-only")
        def only_operator(self):
            assert sp.sender in self.data.operators or sp.sender == self.data.admin, "NOT_OPERATOR"

        @sp.entrypoint
        def open(self, token, token_id, period, snapshot_level, deadline):
            self.only_operator()
            assert sp.amount > sp.mutez(0), "ZERO_AMOUNT"
            assert snapshot_level <= sp.level, "FUTURE_SNAPSHOT"
            assert deadline >= sp.add_days(sp.now, 365), "DEADLINE_TOO_SOON"
            id_ = self.data.next_id
            self.data.next_id += 1
            self.data.distributions[id_] = sp.record(
                token=token,
                token_id=token_id,
                period=period,
                snapshot_level=snapshot_level,
                payer=sp.sender,
                total=sp.amount,
                allocated=sp.mutez(0),
                claimed=sp.mutez(0),
                deadline=deadline,
                final=False,
            )
            sp.emit(
                sp.record(
                    id=id_,
                    token=token,
                    token_id=token_id,
                    period=period,
                    snapshot_level=snapshot_level,
                    total=sp.amount,
                    deadline=deadline,
                ),
                tag="rent_open",
            )

        @sp.entrypoint
        def allocate(self, id, shares):
            """Set holders' shares. Naming a holder again replaces their share."""
            sp.cast(shares, list[rent_types.share])
            self.only_operator()
            assert id in self.data.distributions, "NO_DISTRIBUTION"
            d = self.data.distributions[id]
            assert not d.final, "FINAL"
            allocated = d.allocated
            for s in shares:
                key = (id, s.holder)
                allocated = allocated - self.data.shares.get(key, default=sp.mutez(0)) + s.amount
                if s.amount == sp.mutez(0):
                    del self.data.shares[key]
                else:
                    self.data.shares[key] = s.amount
                sp.emit(sp.record(id=id, holder=s.holder, amount=s.amount), tag="rent_share")
            assert allocated <= d.total, "OVER_TOTAL"
            self.data.distributions[id].allocated = allocated

        @sp.entrypoint
        def finalize(self, id):
            self.only_operator()
            assert id in self.data.distributions, "NO_DISTRIBUTION"
            d = self.data.distributions[id]
            assert not d.final, "FINAL"
            assert d.allocated == d.total, "NOT_FULLY_ALLOCATED"
            self.data.distributions[id].final = True
            sp.emit(sp.record(id=id), tag="rent_final")

        @sp.entrypoint
        def cancel(self, id):
            """Refund a distribution that was not finalized."""
            self.only_operator()
            assert id in self.data.distributions, "NO_DISTRIBUTION"
            d = self.data.distributions[id]
            assert not d.final, "FINAL"
            del self.data.distributions[id]
            sp.send(d.payer, d.total)
            sp.emit(sp.record(id=id), tag="rent_cancel")

        @sp.entrypoint
        def claim(self, holder, ids):
            """Pay a holder their shares of these distributions."""
            sp.cast(ids, list[sp.nat])
            due = sp.mutez(0)
            for id in ids:
                assert id in self.data.distributions, "NO_DISTRIBUTION"
                assert self.data.distributions[id].final, "NOT_FINAL"
                key = (id, holder)
                assert key in self.data.shares, "NOTHING_TO_CLAIM"
                share = self.data.shares[key]
                del self.data.shares[key]
                self.data.distributions[id].claimed += share
                due += share
                sp.emit(sp.record(id=id, holder=holder, amount=share), tag="rent_claim")
            assert due > sp.mutez(0), "NOTHING_TO_CLAIM"
            sp.send(holder, due)

        @sp.entrypoint
        def reclaim(self, id, receiver):
            """After the deadline, return what nobody collected. Ends the distribution."""
            self.only_admin()
            assert id in self.data.distributions, "NO_DISTRIBUTION"
            d = self.data.distributions[id]
            assert d.final, "NOT_FINAL"
            assert sp.now >= d.deadline, "BEFORE_DEADLINE"
            left = d.total - d.claimed
            del self.data.distributions[id]
            if left > sp.mutez(0):
                sp.send(receiver, left)
            sp.emit(sp.record(id=id, receiver=receiver, amount=left), tag="rent_reclaim")

        @sp.entrypoint
        def set_operator(self, operator, active):
            self.only_admin()
            if active:
                self.data.operators.add(operator)
            else:
                self.data.operators.remove(operator)
            sp.emit(sp.record(operator=operator, active=active), tag="operator")

        @sp.entrypoint
        def propose_admin(self, admin):
            self.only_admin()
            self.data.pending_admin = sp.Some(admin)

        @sp.entrypoint
        def accept_admin(self):
            assert self.data.pending_admin == sp.Some(sp.sender), "NOT_PENDING_ADMIN"
            self.data.admin = sp.sender
            self.data.pending_admin = None
            sp.emit(sp.record(admin=sp.sender), tag="admin")

        @sp.onchain_view
        def get_distribution(self, id):
            return self.data.distributions.get_opt(id)

        @sp.onchain_view
        def get_share(self, params):
            return self.data.shares.get((params.id, params.holder), default=sp.mutez(0))
