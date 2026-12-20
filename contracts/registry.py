"""Allowlist registry: which addresses may hold property units.

Holds a tier and an expiry per address and nothing else: no names, documents or
provider references. The KYC service writes statuses through an operator key;
the admin (a multisig) appoints operators and can block an address, for example
after a sanctions match. A block wins over any status, and operators cannot
lift it.

Property tokens read the is_allowed and is_blocked views on every transfer.
"""

import smartpy as sp


@sp.module
def rtypes():
    status: type = sp.record(tier=sp.nat, expiry=sp.option[sp.timestamp])
    status_update: type = sp.record(address=sp.address, tier=sp.nat, expiry=sp.option[sp.timestamp])
    allowed_query: type = sp.record(address=sp.address, min_tier=sp.nat)


@sp.module
def registry():
    import rtypes

    class Registry(sp.Contract):
        def __init__(self, admin, metadata):
            self.data.admin = admin
            self.data.pending_admin = sp.cast(None, sp.option[sp.address])
            self.data.operators = sp.cast(set(), sp.set[sp.address])
            self.data.statuses = sp.cast(sp.big_map(), sp.big_map[sp.address, rtypes.status])
            self.data.blocked = sp.cast(sp.big_map(), sp.big_map[sp.address, sp.unit])
            self.data.metadata = metadata

        @sp.private(with_storage="read-only")
        def only_admin(self):
            assert sp.sender == self.data.admin, "NOT_ADMIN"

        @sp.entrypoint
        def set_status(self, batch):
            """Set the tier and expiry of addresses. Tier 0 removes the address."""
            sp.cast(batch, list[rtypes.status_update])
            assert sp.sender in self.data.operators or sp.sender == self.data.admin, "NOT_OPERATOR"
            for u in batch:
                if u.tier == 0:
                    del self.data.statuses[u.address]
                else:
                    if u.expiry.is_some():
                        assert u.expiry.unwrap_some() > sp.now, "EXPIRED"
                    self.data.statuses[u.address] = sp.record(tier=u.tier, expiry=u.expiry)
                sp.emit(sp.record(address=u.address, tier=u.tier, expiry=u.expiry), tag="status")

        @sp.entrypoint
        def set_blocked(self, address, blocked):
            self.only_admin()
            if blocked:
                self.data.blocked[address] = ()
            else:
                del self.data.blocked[address]
            sp.emit(sp.record(address=address, blocked=blocked), tag="blocked")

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
        def is_allowed(self, query):
            """Whether the address holds an unexpired status of at least min_tier and is not blocked."""
            sp.cast(query, rtypes.allowed_query)
            ok = False
            if query.address in self.data.statuses and not (query.address in self.data.blocked):
                s = self.data.statuses[query.address]
                ok = s.tier >= query.min_tier
                if s.expiry.is_some():
                    ok = ok and s.expiry.unwrap_some() > sp.now
            return ok

        @sp.onchain_view
        def is_blocked(self, address):
            return address in self.data.blocked

        @sp.onchain_view
        def get_status(self, address):
            return self.data.statuses.get_opt(address)
