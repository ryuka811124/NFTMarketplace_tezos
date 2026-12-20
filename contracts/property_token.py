"""Terrastra property units: an FA2.1 (TZIP-26) token with transfer rules.

One contract per property (one SPV). Each token id is a class of units, such as
a tranche, with its own rules: the lowest verification tier that may hold it
and the date until which holders cannot resell it.

Not for mainnet before counsel signs off: these units are securities.

Every transfer checks, in the contract and not only in the website:
- the receiver is allowed by the registry at the class's tier,
- the sender is not blocked (an expired verification does not trap units: the
  holder can still sell to a verified buyer),
- the class's lock-up has ended, and the token is not paused.

Because the marketplace moves tokens as the seller's operator and never holds
them, it needs no status of its own.

The admin, a multisig, can move units without the holder's signature
(forced_transfer) for lost keys and court orders. Holders must be told about
this. The receiver must still be verified, and the event carries the hash of
the document that justifies the move.

FA2.1 entrypoints, views and events are implemented except tickets: an exported
ticket could change hands without passing the registry, so export is refused.
"""

import smartpy as sp
from smartpy.templates import fa2_types

t = fa2_types.t


@sp.module
def ptypes():
    class_rules: type = sp.record(
        min_tier=sp.nat,
        locked_until=sp.option[sp.timestamp],
        max_supply=sp.nat,
    )
    new_class: type = sp.record(metadata=sp.map[sp.string, sp.bytes], rules=class_rules)
    mint_tx: type = sp.record(to_=sp.address, token_id=sp.nat, amount=sp.nat).layout(("to_", ("token_id", "amount")))
    allowed_query: type = sp.record(address=sp.address, min_tier=sp.nat)
    document: type = sp.record(sha256=sp.bytes, added=sp.timestamp)
    delta_key: type = sp.record(owner=sp.address, token_id=sp.nat)


@sp.module
def property_token():
    import ptypes
    import t

    class PropertyToken(sp.Contract):
        def __init__(self, admin, registry, metadata):
            self.data.admin = admin
            self.data.pending_admin = sp.cast(None, sp.option[sp.address])
            self.data.registry = registry
            self.data.paused = False
            self.data.ledger = sp.cast(sp.big_map(), t.ledger_fungible)
            self.data.supply = sp.cast(sp.big_map(), t.supply_fungible)
            self.data.operators = sp.cast(sp.big_map(), sp.big_map[t.operator_permission, sp.unit])
            self.data.allowances = sp.cast(sp.big_map(), sp.big_map[t.spender_key, sp.nat])
            self.data.rules = sp.cast(sp.big_map(), sp.big_map[sp.nat, ptypes.class_rules])
            self.data.minters = sp.cast(set(), sp.set[sp.address])
            self.data.documents = sp.cast(sp.big_map(), sp.big_map[sp.string, ptypes.document])
            self.data.token_metadata = sp.cast(sp.big_map(), t.token_metadata)
            self.data.metadata = sp.cast(metadata, t.metadata)
            self.data.next_token_id = sp.nat(0)

        # ------------------------------------------------------------ helpers

        @sp.private(with_storage="read-only")
        def only_admin(self):
            assert sp.sender == self.data.admin, "NOT_ADMIN"

        @sp.private(with_storage="read-only")
        def check_receiver(self, params):
            """The registry allows this address to hold units of this class."""
            assert params.token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
            query = sp.cast(
                sp.record(address=params.address, min_tier=self.data.rules[params.token_id].min_tier), ptypes.allowed_query
            )
            assert sp.view("is_allowed", self.data.registry, query, sp.bool).unwrap_some(error="NO_REGISTRY"), "RECEIVER_NOT_VERIFIED"

        @sp.private(with_storage="read-only")
        def check_release(self, params):
            """The sender may let go of units of this class now."""
            assert params.token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
            assert not self.data.paused, "PAUSED"
            lock = self.data.rules[params.token_id].locked_until
            if lock.is_some():
                assert lock.unwrap_some() <= sp.now, "LOCKED_UP"
            assert not sp.view("is_blocked", self.data.registry, params.address, sp.bool).unwrap_some(error="NO_REGISTRY"), "SENDER_BLOCKED"

        @sp.private(with_storage="read-write")
        def debit(self, params):
            key = (params.owner, params.token_id)
            left = sp.as_nat(self.data.ledger.get(key, default=0) - params.amount, error="FA2_INSUFFICIENT_BALANCE")
            if left == 0:
                del self.data.ledger[key]
            else:
                self.data.ledger[key] = left
            return left

        @sp.private(with_storage="read-write")
        def credit(self, params):
            key = (params.owner, params.token_id)
            now_held = self.data.ledger.get(key, default=0) + params.amount
            if params.amount > 0:
                self.data.ledger[key] = now_held
            return now_held

        # ----------------------------------------------------- FA2 and FA2.1

        @sp.entrypoint
        def transfer(self, batch):
            sp.cast(batch, t.transfer_param)
            deltas = sp.cast({}, t.balance_delta)
            for transfer in batch:
                for tx in transfer.txs:
                    assert tx.token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
                    permission = sp.record(owner=transfer.from_, operator=sp.sender, token_id=tx.token_id)
                    if sp.sender != transfer.from_ and not (permission in self.data.operators):
                        spender = sp.record(owner=transfer.from_, spender=sp.sender, token_id=tx.token_id)
                        self.data.allowances[spender] = sp.as_nat(
                            self.data.allowances.get(spender, default=0) - tx.amount,
                            error=("FA2_NOT_OPERATOR", "FA2.1_INSUFFICIENT_ALLOWANCE"),
                        )
                    self.check_release(sp.record(address=transfer.from_, token_id=tx.token_id))
                    self.check_receiver(sp.record(address=tx.to_, token_id=tx.token_id))
                    _ = self.debit(sp.record(owner=transfer.from_, token_id=tx.token_id, amount=tx.amount))
                    _ = self.credit(sp.record(owner=tx.to_, token_id=tx.token_id, amount=tx.amount))
                    out = sp.record(owner=transfer.from_, token_id=tx.token_id)
                    into = sp.record(owner=tx.to_, token_id=tx.token_id)
                    deltas[out] = deltas.get(out, default=0) - sp.to_int(tx.amount)
                    deltas[into] = deltas.get(into, default=0) + sp.to_int(tx.amount)
                    sp.emit(
                        sp.cast(sp.record(from_=transfer.from_, to_=tx.to_, token_id=tx.token_id, amount=tx.amount), t.transfer_event),
                        tag="transfer_event",
                    )
            for change in deltas.items():
                if change.value != 0:
                    sp.emit(
                        sp.cast(
                            sp.record(
                                owner=change.key.owner,
                                token_id=change.key.token_id,
                                new_balance=self.data.ledger.get((change.key.owner, change.key.token_id), default=0),
                                diff=change.value,
                            ),
                            t.balance_update_event,
                        ),
                        tag="balance_update",
                    )

        @sp.entrypoint
        def update_operators(self, batch):
            sp.cast(batch, t.update_operators_param)
            for action in batch:
                match action:
                    case add_operator(p):
                        assert p.owner == sp.sender, "FA2_NOT_OWNER"
                        self.data.operators[p] = ()
                        sp.emit(
                            sp.cast(sp.record(owner=p.owner, operator=p.operator, token_id=p.token_id, is_operator=True), t.operator_update_event),
                            tag="operator_update",
                        )
                    case remove_operator(p):
                        assert p.owner == sp.sender, "FA2_NOT_OWNER"
                        del self.data.operators[p]
                        sp.emit(
                            sp.cast(sp.record(owner=p.owner, operator=p.operator, token_id=p.token_id, is_operator=False), t.operator_update_event),
                            tag="operator_update",
                        )

        @sp.entrypoint
        def approve(self, batch):
            """Raise or lower how many units a spender may move for the owner."""
            sp.cast(batch, t.approve_param)
            for u in batch:
                assert u.owner == sp.sender, "FA2_NOT_OWNER"
                key = sp.record(owner=u.owner, spender=u.spender, token_id=u.token_id)
                old = self.data.allowances.get(key, default=0)
                new = old
                match u.action:
                    case increase(amount):
                        new = old + amount
                    case decrease(amount):
                        new = sp.as_nat(sp.max(old - amount, 0))
                if new == 0:
                    del self.data.allowances[key]
                else:
                    self.data.allowances[key] = new
                sp.emit(
                    sp.cast(
                        sp.record(owner=u.owner, spender=u.spender, token_id=u.token_id, new_allowance=new, diff=new - old),
                        t.allowance_update_event,
                    ),
                    tag="allowance_update",
                )

        @sp.entrypoint
        def balance_of(self, params):
            sp.cast(params, t.balance_of_param)
            answers = sp.cast([], list[t.balance_of_response])
            for request in reversed(params.requests):
                assert request.token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
                answers.push(sp.record(request=request, balance=self.data.ledger.get((request.owner, request.token_id), default=0)))
            sp.transfer(answers, sp.mutez(0), params.callback)

        # ------------------------------------------------------------ issuing

        @sp.entrypoint
        def create_class(self, params):
            """Add a class of units. Nothing is minted yet."""
            sp.cast(params, ptypes.new_class)
            self.only_admin()
            assert params.rules.max_supply > 0, "ZERO_SUPPLY"
            token_id = self.data.next_token_id
            self.data.next_token_id += 1
            self.data.token_metadata[token_id] = sp.record(token_id=token_id, token_info=params.metadata)
            self.data.rules[token_id] = params.rules
            self.data.supply[token_id] = 0
            sp.emit(
                sp.cast(sp.record(token_id=token_id, new_metadata=sp.Some(params.metadata)), t.token_metadata_update_event),
                tag="token_metadata_update",
            )
            sp.emit(
                sp.record(
                    token_id=token_id,
                    min_tier=params.rules.min_tier,
                    locked_until=params.rules.locked_until,
                    max_supply=params.rules.max_supply,
                ),
                tag="rules",
            )

        @sp.entrypoint
        def mint(self, batch):
            """Issue units to verified holders. Allowed during the lock-up."""
            sp.cast(batch, list[ptypes.mint_tx])
            assert sp.sender == self.data.admin or sp.sender in self.data.minters, "NOT_MINTER"
            assert not self.data.paused, "PAUSED"
            for tx in batch:
                assert tx.amount > 0, "ZERO_AMOUNT"
                self.check_receiver(sp.record(address=tx.to_, token_id=tx.token_id))
                supply = self.data.supply[tx.token_id] + tx.amount
                assert supply <= self.data.rules[tx.token_id].max_supply, "OVER_SUPPLY"
                self.data.supply[tx.token_id] = supply
                held = self.credit(sp.record(owner=tx.to_, token_id=tx.token_id, amount=tx.amount))
                sp.emit(
                    sp.cast(sp.record(token_id=tx.token_id, new_total_supply=supply, diff=sp.to_int(tx.amount)), t.total_supply_update_event),
                    tag="total_supply_update",
                )
                sp.emit(
                    sp.cast(sp.record(owner=tx.to_, token_id=tx.token_id, new_balance=held, diff=sp.to_int(tx.amount)), t.balance_update_event),
                    tag="balance_update",
                )

        @sp.entrypoint
        def redeem(self, owner, token_id, amount):
            """Destroy units the SPV has bought back. The owner must have approved the admin as operator."""
            self.only_admin()
            assert token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
            assert amount > 0, "ZERO_AMOUNT"
            assert sp.record(owner=owner, operator=sp.sender, token_id=token_id) in self.data.operators or owner == sp.sender, "FA2_NOT_OPERATOR"
            left = self.debit(sp.record(owner=owner, token_id=token_id, amount=amount))
            supply = sp.as_nat(self.data.supply[token_id] - amount)
            self.data.supply[token_id] = supply
            sp.emit(
                sp.cast(sp.record(token_id=token_id, new_total_supply=supply, diff=-sp.to_int(amount)), t.total_supply_update_event),
                tag="total_supply_update",
            )
            sp.emit(
                sp.cast(sp.record(owner=owner, token_id=token_id, new_balance=left, diff=-sp.to_int(amount)), t.balance_update_event),
                tag="balance_update",
            )

        # --------------------------------------------------------- compliance

        @sp.entrypoint
        def forced_transfer(self, from_, to_, token_id, amount, reason):
            """Move units without the holder: lost keys, or a court order. `reason` is a document's SHA-256."""
            sp.cast(reason, sp.bytes)
            self.only_admin()
            assert sp.len(reason) == 32, "REASON_NOT_SHA256"
            assert amount > 0, "ZERO_AMOUNT"
            self.check_receiver(sp.record(address=to_, token_id=token_id))
            left = self.debit(sp.record(owner=from_, token_id=token_id, amount=amount))
            held = self.credit(sp.record(owner=to_, token_id=token_id, amount=amount))
            sp.emit(sp.cast(sp.record(from_=from_, to_=to_, token_id=token_id, amount=amount), t.transfer_event), tag="transfer_event")
            sp.emit(
                sp.cast(sp.record(owner=from_, token_id=token_id, new_balance=left, diff=-sp.to_int(amount)), t.balance_update_event),
                tag="balance_update",
            )
            sp.emit(
                sp.cast(sp.record(owner=to_, token_id=token_id, new_balance=held, diff=sp.to_int(amount)), t.balance_update_event),
                tag="balance_update",
            )
            sp.emit(sp.record(from_=from_, to_=to_, token_id=token_id, amount=amount, reason=reason), tag="forced_transfer")

        @sp.entrypoint
        def set_rules(self, token_id, min_tier, locked_until):
            """Change who may hold a class and its lock-up. max_supply is fixed."""
            self.only_admin()
            assert token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
            self.data.rules[token_id].min_tier = min_tier
            self.data.rules[token_id].locked_until = locked_until
            sp.emit(
                sp.record(
                    token_id=token_id, min_tier=min_tier, locked_until=locked_until, max_supply=self.data.rules[token_id].max_supply
                ),
                tag="rules",
            )

        @sp.entrypoint
        def set_document(self, name, sha256):
            """Record a document's hash, so holders can check their copy. The file itself stays off-chain."""
            sp.cast(sha256, sp.bytes)
            self.only_admin()
            assert sp.len(sha256) == 32, "NOT_SHA256"
            self.data.documents[name] = sp.record(sha256=sha256, added=sp.now)
            sp.emit(sp.record(name=name, sha256=sha256), tag="document")

        @sp.entrypoint
        def set_registry(self, registry):
            self.only_admin()
            self.data.registry = registry
            sp.emit(sp.record(registry=registry), tag="registry")

        @sp.entrypoint
        def set_minter(self, minter, active):
            """For example the drops contract, for a primary sale."""
            self.only_admin()
            if active:
                self.data.minters.add(minter)
            else:
                self.data.minters.remove(minter)
            sp.emit(sp.record(minter=minter, active=active), tag="minter")

        @sp.entrypoint
        def set_paused(self, paused):
            self.only_admin()
            self.data.paused = paused
            sp.emit(sp.record(paused=paused), tag="paused")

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

        # -------------------------------------------------------------- views

        @sp.onchain_view
        def get_balance(self, request):
            sp.cast(request, t.balance_of_request)
            assert request.token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
            return self.data.ledger.get((request.owner, request.token_id), default=0)

        @sp.onchain_view
        def get_total_supply(self, token_id):
            assert token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
            return self.data.supply[token_id]

        @sp.onchain_view
        def is_operator(self, permission):
            sp.cast(permission, t.operator_permission)
            return permission in self.data.operators

        @sp.onchain_view
        def get_allowance(self, key):
            sp.cast(key, t.spender_key)
            return self.data.allowances.get(key, default=0)

        @sp.onchain_view
        def get_token_metadata(self, token_id):
            assert token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
            return self.data.token_metadata[token_id].token_info

        @sp.onchain_view
        def is_token(self, token_id):
            return token_id in self.data.rules

        @sp.onchain_view
        def get_rules(self, token_id):
            return self.data.rules.get_opt(token_id)

        @sp.onchain_view
        def get_document(self, name):
            return self.data.documents.get_opt(name)
