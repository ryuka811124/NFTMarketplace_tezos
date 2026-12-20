"""Terrastra art and game collections (FA2, TZIP-12).

One contract holds many tokens, each an edition of one or more units. Two uses:

- A curated collection: only the admin creates tokens (open = False).
- The shared studio contract: anyone creates tokens, and each creator controls
  only their own (open = True).

Rules the contract enforces:

- A token's max_supply is fixed when it is created. Burned units are never
  minted again.
- Metadata (TZIP-21) can change until its creator freezes it, for example to
  reveal a drop. Freezing is permanent.
- The royalty is fixed when the token is created, and the marketplace reads it
  through the token_royalty view. Put the same shares in the TZIP-21 metadata,
  for other markets.
- A creator can let another contract, such as the drops contract, mint their
  tokens (set_minter).

Transfers, operators and balances come from SmartPy's FA2 library.
"""

import smartpy as sp
from smartpy.templates import fa2_lib

main = fa2_lib.main


@sp.module
def ctypes():
    token_rules: type = sp.record(
        creator=sp.address,
        royalty_receiver=sp.address,
        royalty_bps=sp.nat,
        max_supply=sp.nat,
        minted=sp.nat,  # ever, burned units included
        frozen=sp.bool,
    )

    new_token: type = sp.record(
        metadata=sp.map[sp.string, sp.bytes],
        max_supply=sp.nat,
        royalty_receiver=sp.address,
        royalty_bps=sp.nat,
        to_=sp.address,  # receives the first units
        amount=sp.nat,  # units minted now; the rest can be minted later
    )

    mint_tx: type = sp.record(to_=sp.address, token_id=sp.nat, amount=sp.nat).layout(("to_", ("token_id", "amount")))
    minter_key: type = sp.pair[sp.address, sp.address]  # creator, minter
    royalty: type = sp.record(receiver=sp.address, bps=sp.nat)


@sp.module
def collection():
    import ctypes
    import main

    class Collection(main.Fungible, main.OnchainviewBalanceOf):
        def __init__(self, admin, metadata, open_to_all):
            main.OnchainviewBalanceOf.__init__(self)
            main.Fungible.__init__(self, metadata, {}, [])
            self.data.admin = admin
            self.data.pending_admin = sp.cast(None, sp.option[sp.address])
            self.data.open_to_all = open_to_all
            self.data.rules = sp.cast(sp.big_map(), sp.big_map[sp.nat, ctypes.token_rules])
            self.data.minters = sp.cast(sp.big_map(), sp.big_map[ctypes.minter_key, sp.unit])

        @sp.private(with_storage="read-only")
        def only_admin(self):
            assert sp.sender == self.data.admin, "NOT_ADMIN"

        # ------------------------------------------------------------ minting

        @sp.entrypoint
        def create(self, batch):
            """Create tokens and mint their first units."""
            sp.cast(batch, list[ctypes.new_token])
            assert self.data.open_to_all or sp.sender == self.data.admin, "NOT_ADMIN"
            for new in batch:
                assert new.max_supply > 0, "ZERO_SUPPLY"
                assert new.amount <= new.max_supply, "OVER_SUPPLY"
                assert new.royalty_bps <= 2_500, "ROYALTY_TOO_HIGH"
                token_id = self.data.next_token_id
                self.data.next_token_id += 1
                self.data.token_metadata[token_id] = sp.record(token_id=token_id, token_info=new.metadata)
                self.data.supply[token_id] = new.amount
                if new.amount > 0:
                    self.data.ledger[(new.to_, token_id)] = new.amount
                self.data.rules[token_id] = sp.record(
                    creator=sp.sender,
                    royalty_receiver=new.royalty_receiver,
                    royalty_bps=new.royalty_bps,
                    max_supply=new.max_supply,
                    minted=new.amount,
                    frozen=False,
                )
                sp.emit(
                    sp.record(
                        token_id=token_id,
                        creator=sp.sender,
                        max_supply=new.max_supply,
                        royalty_receiver=new.royalty_receiver,
                        royalty_bps=new.royalty_bps,
                    ),
                    tag="create",
                )

        @sp.entrypoint
        def mint(self, batch):
            """Mint more units of existing tokens, up to max_supply: their creator, or a minter they chose."""
            sp.cast(batch, list[ctypes.mint_tx])
            for tx in batch:
                assert tx.token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
                rules = self.data.rules[tx.token_id]
                assert sp.sender == rules.creator or (rules.creator, sp.sender) in self.data.minters, "NOT_MINTER"
                assert tx.amount > 0, "ZERO_AMOUNT"
                minted = rules.minted + tx.amount
                assert minted <= rules.max_supply, "OVER_SUPPLY"
                self.data.rules[tx.token_id].minted = minted
                self.data.supply[tx.token_id] += tx.amount
                key = (tx.to_, tx.token_id)
                self.data.ledger[key] = self.data.ledger.get(key, default=0) + tx.amount

        @sp.entrypoint
        def set_minter(self, minter, allowed):
            """Let a contract or address mint every token the sender created, or stop it."""
            if allowed:
                self.data.minters[(sp.sender, minter)] = ()
            else:
                del self.data.minters[(sp.sender, minter)]
            sp.emit(sp.record(creator=sp.sender, minter=minter, allowed=allowed), tag="minter")

        @sp.entrypoint
        def burn(self, token_id, amount):
            """Destroy units the sender holds. They cannot be minted again."""
            assert amount > 0, "ZERO_AMOUNT"
            key = (sp.sender, token_id)
            left = sp.as_nat(self.data.ledger.get(key, default=0) - amount, error="FA2_INSUFFICIENT_BALANCE")
            if left == 0:
                del self.data.ledger[key]
            else:
                self.data.ledger[key] = left
            self.data.supply[token_id] = sp.as_nat(self.data.supply[token_id] - amount)

        # ----------------------------------------------------------- metadata

        @sp.entrypoint
        def set_token_metadata(self, token_id, metadata):
            assert token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
            rules = self.data.rules[token_id]
            assert sp.sender == rules.creator, "NOT_CREATOR"
            assert not rules.frozen, "METADATA_FROZEN"
            self.data.token_metadata[token_id] = sp.record(token_id=token_id, token_info=metadata)
            sp.emit(sp.record(token_id=token_id), tag="metadata")

        @sp.entrypoint
        def freeze(self, token_ids):
            """Fix the metadata of these tokens for good."""
            sp.cast(token_ids, list[sp.nat])
            for token_id in token_ids:
                assert token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
                assert sp.sender == self.data.rules[token_id].creator, "NOT_CREATOR"
                self.data.rules[token_id].frozen = True
                sp.emit(sp.record(token_id=token_id), tag="freeze")

        # -------------------------------------------------------------- admin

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
        def token_royalty(self, token_id):
            """Receiver and rate (basis points) of a token's creator royalty."""
            assert token_id in self.data.rules, "FA2_TOKEN_UNDEFINED"
            rules = self.data.rules[token_id]
            return sp.cast(sp.record(receiver=rules.royalty_receiver, bps=rules.royalty_bps), ctypes.royalty)

        @sp.onchain_view
        def token_rules(self, token_id):
            return self.data.rules.get_opt(token_id)
