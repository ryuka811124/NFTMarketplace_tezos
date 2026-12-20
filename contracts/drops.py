"""Terrastra drops: timed primary sales with a supply cap and a limit per wallet.

A drop sells units of a token that already exists in a collection or property
contract, by calling that contract's `mint`. Before it opens:

1. The creator creates the token (or a run of tokens, for a drop of one-offs)
   with nothing minted yet.
2. The creator lets this contract mint it: set_minter on the token contract.
3. The admin calls configure_drop.

In a serial drop, unit n is token `token_id + n`: buyers get consecutive
tokens. Their order is public, so reveal metadata only after the sale if some
pieces are rarer than others.

Each payment is split in the same operation between the treasury (the fee) and
the drop's receiver. Nothing stays in this contract. Property units can be sold
this way too: their token contract refuses buyers who are not verified.

Against bots, a drop can name a guard: a public key. Then every mint needs a
permit, which is the guard's signature over this contract, the chain, the drop,
the buyer and an expiry. The Terrastra API holds that key and gives permits
only to wallets that pass its checks. A limit per wallet alone does little,
because wallets are free.
"""

import smartpy as sp


@sp.module
def dtypes():
    config: type = sp.record(
        fa2=sp.address,
        token_id=sp.nat,
        serial=sp.bool,
        price=sp.mutez,
        supply=sp.nat,
        per_wallet=sp.nat,
        start=sp.timestamp,
        end=sp.option[sp.timestamp],
        receiver=sp.address,
        guard=sp.option[sp.key],
    )
    drop: type = sp.record(config=config, minted=sp.nat, active=sp.bool)
    permit: type = sp.record(expiry=sp.timestamp, signature=sp.signature)
    # What the guard signs. Keep in step with apps/api/src/permits.ts.
    permitted: type = sp.record(
        contract=sp.address, chain=sp.chain_id, drop_id=sp.nat, buyer=sp.address, expiry=sp.timestamp
    ).layout(("contract", ("chain", ("drop_id", ("buyer", "expiry")))))
    mint_tx: type = sp.record(to_=sp.address, token_id=sp.nat, amount=sp.nat).layout(("to_", ("token_id", "amount")))


@sp.module
def drops():
    import dtypes

    class Drops(sp.Contract):
        def __init__(self, admin, treasury, fee_bps, metadata):
            self.data.admin = admin
            self.data.pending_admin = sp.cast(None, sp.option[sp.address])
            self.data.treasury = treasury
            self.data.fee_bps = fee_bps
            self.data.next_drop_id = sp.nat(1)
            self.data.drops = sp.cast(sp.big_map(), sp.big_map[sp.nat, dtypes.drop])
            self.data.bought = sp.cast(sp.big_map(), sp.big_map[sp.pair[sp.nat, sp.address], sp.nat])
            self.data.metadata = metadata

        @sp.private(with_storage="read-only")
        def only_admin(self):
            assert sp.sender == self.data.admin, "NOT_ADMIN"

        @sp.entrypoint
        def configure_drop(self, drop_id, config):
            """Add a drop (drop_id None), or change one that has not sold anything yet."""
            sp.cast(drop_id, sp.option[sp.nat])
            sp.cast(config, dtypes.config)
            self.only_admin()
            assert config.supply > 0, "ZERO_SUPPLY"
            assert config.per_wallet > 0, "ZERO_PER_WALLET"
            if config.end.is_some():
                assert config.end.unwrap_some() > config.start, "ENDS_BEFORE_START"
            id_ = self.data.next_drop_id
            match drop_id:
                case Some(existing):
                    assert existing in self.data.drops, "NO_DROP"
                    assert self.data.drops[existing].minted == 0, "ALREADY_SELLING"
                    id_ = existing
                case None:
                    self.data.next_drop_id += 1
            self.data.drops[id_] = sp.record(config=config, minted=0, active=True)
            sp.emit(
                sp.record(
                    drop_id=id_,
                    fa2=config.fa2,
                    token_id=config.token_id,
                    serial=config.serial,
                    price=config.price,
                    supply=config.supply,
                    per_wallet=config.per_wallet,
                    start=config.start,
                    end=config.end,
                    receiver=config.receiver,
                    guard=config.guard,
                ),
                tag="drop",
            )

        @sp.entrypoint
        def set_active(self, drop_id, active):
            """Stop a drop, or let it continue."""
            self.only_admin()
            assert drop_id in self.data.drops, "NO_DROP"
            self.data.drops[drop_id].active = active
            sp.emit(sp.record(drop_id=drop_id, active=active), tag="drop_active")

        @sp.entrypoint
        def mint(self, drop_id, amount, permit):
            sp.cast(permit, sp.option[dtypes.permit])
            assert drop_id in self.data.drops, "NO_DROP"
            d = self.data.drops[drop_id]
            c = d.config
            assert d.active, "DROP_STOPPED"
            assert sp.now >= c.start, "NOT_STARTED"
            if c.end.is_some():
                assert sp.now < c.end.unwrap_some(), "ENDED"
            if c.guard.is_some():
                given = permit.unwrap_some(error="PERMIT_NEEDED")
                assert sp.now < given.expiry, "PERMIT_EXPIRED"
                signed = sp.cast(
                    sp.record(
                        contract=sp.self_address, chain=sp.chain_id, drop_id=drop_id, buyer=sp.sender, expiry=given.expiry
                    ),
                    dtypes.permitted,
                )
                assert sp.check_signature(c.guard.unwrap_some(), given.signature, sp.pack(signed)), "BAD_PERMIT"
            assert amount > 0, "ZERO_AMOUNT"
            minted = d.minted + amount
            assert minted <= c.supply, "SOLD_OUT"
            key = (drop_id, sp.sender)
            bought = self.data.bought.get(key, default=0) + amount
            assert bought <= c.per_wallet, "WALLET_LIMIT"
            assert sp.amount == sp.mul(c.price, amount), "WRONG_AMOUNT"
            self.data.drops[drop_id].minted = minted
            self.data.bought[key] = bought

            txs = sp.cast([], list[dtypes.mint_tx])
            first = c.token_id
            if c.serial:
                first = c.token_id + d.minted
                for i in range(0, amount):
                    txs.push(sp.record(to_=sp.sender, token_id=first + i, amount=1))
            else:
                txs.push(sp.record(to_=sp.sender, token_id=c.token_id, amount=amount))
            target = sp.contract(list[dtypes.mint_tx], c.fa2, entrypoint="mint").unwrap_some(error="NOT_MINTABLE")
            sp.transfer(txs, sp.mutez(0), target)

            fee = sp.split_tokens(sp.amount, self.data.fee_bps, 10_000)
            if fee > sp.mutez(0):
                sp.send(self.data.treasury, fee)
            if sp.amount > fee:
                sp.send(c.receiver, sp.amount - fee)
            sp.emit(
                sp.record(drop_id=drop_id, buyer=sp.sender, amount=amount, price=c.price, first_token_id=first), tag="drop_mint"
            )

        @sp.entrypoint
        def set_fee(self, fee_bps):
            self.only_admin()
            assert fee_bps <= 1_000, "FEE_TOO_HIGH"
            self.data.fee_bps = fee_bps
            sp.emit(sp.record(fee_bps=fee_bps), tag="fee")

        @sp.entrypoint
        def set_treasury(self, treasury):
            self.only_admin()
            self.data.treasury = treasury
            sp.emit(sp.record(treasury=treasury), tag="treasury")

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
        def get_drop(self, drop_id):
            return self.data.drops.get_opt(drop_id)

        @sp.onchain_view
        def bought_by(self, params):
            return self.data.bought.get((params.drop_id, params.address), default=0)
