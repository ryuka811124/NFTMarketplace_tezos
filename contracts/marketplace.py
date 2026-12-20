"""Terrastra marketplace.

Fixed-price listings, cart purchases, item and collection offers, with the
creator royalty and the marketplace fee paid in the same operation as the sale.

- Listings do not hold the token. The seller makes this contract an operator
  of the FA2 contract (update_operators); a purchase fails cleanly if the
  seller has since revoked that approval or no longer owns the token.
- Offers hold their tez in this contract until accepted or cancelled. A bidder
  can always take an offer back, even while the marketplace is paused.
- An offer covers one token, any token of the collection, or any token in a set
  the bidder names (a trait offer).
- Only collections registered by the admin can be listed or bid on; the admin
  sets each collection's royalty receiver and rate there. In a collection with
  many creators (per_token), the rate comes from its token_royalty view.
- Every state change emits an event. The Terrastra indexer reads these events
  (apps/api/src/indexer/indexer.ts); keep tags and field names in step with it.

The admin should be a multisig. Amounts are in mutez; rates in basis points.
"""

import smartpy as sp


@sp.module
def mtypes():
    listing: type = sp.record(
        fa2=sp.address,
        token_id=sp.nat,
        seller=sp.address,
        price=sp.mutez,  # per unit
        amount=sp.nat,  # units still for sale
        expiry=sp.option[sp.timestamp],
    )

    offer: type = sp.record(
        fa2=sp.address,
        token_id=sp.option[sp.nat],  # None: any token of the collection, or
        token_ids=sp.set[sp.nat],  # any of these (a trait offer) if not empty
        bidder=sp.address,
        price=sp.mutez,
        expiry=sp.option[sp.timestamp],
    )

    collection: type = sp.record(
        royalty_receiver=sp.address,
        royalty_bps=sp.nat,
        per_token=sp.bool,  # ask the FA2 contract's token_royalty view first
        active=sp.bool,
    )

    royalty: type = sp.record(receiver=sp.address, bps=sp.nat)

    purchase: type = sp.record(listing_id=sp.nat, amount=sp.nat)

    # FA2 transfer parameter, with the layout TZIP-12 requires.
    fa2_tx: type = sp.record(to_=sp.address, token_id=sp.nat, amount=sp.nat).layout(
        ("to_", ("token_id", "amount"))
    )
    fa2_transfer: type = list[
        sp.record(from_=sp.address, txs=list[fa2_tx]).layout(("from_", "txs"))
    ]


@sp.module
def marketplace():
    import mtypes

    class Marketplace(sp.Contract):
        def __init__(self, admin, treasury, fee_bps, metadata):
            self.data.admin = admin
            self.data.pending_admin = sp.cast(None, sp.option[sp.address])
            self.data.treasury = treasury
            self.data.fee_bps = fee_bps
            self.data.paused = False
            self.data.next_listing_id = sp.nat(1)
            self.data.next_offer_id = sp.nat(1)
            self.data.listings = sp.cast(sp.big_map(), sp.big_map[sp.nat, mtypes.listing])
            self.data.offers = sp.cast(sp.big_map(), sp.big_map[sp.nat, mtypes.offer])
            self.data.collections = sp.cast(sp.big_map(), sp.big_map[sp.address, mtypes.collection])
            self.data.metadata = metadata

        # ------------------------------------------------------------ helpers

        @sp.private(with_storage="read-only")
        def collection_of(self, fa2):
            assert fa2 in self.data.collections, "UNKNOWN_COLLECTION"
            c = self.data.collections[fa2]
            assert c.active, "COLLECTION_INACTIVE"
            return c

        @sp.private(with_storage="read-only")
        def split(self, params):
            """Royalty for the creator, fee for the treasury, and the rest for the seller."""
            c = self.data.collections[params.fa2]
            rate = sp.cast(sp.record(receiver=c.royalty_receiver, bps=c.royalty_bps), mtypes.royalty)
            if c.per_token:
                found = sp.view("token_royalty", params.fa2, params.token_id, mtypes.royalty)
                if found.is_some():
                    rate = found.unwrap_some()
                    assert rate.bps <= 2_500, "ROYALTY_TOO_HIGH"
            royalty = sp.split_tokens(params.gross, rate.bps, 10_000)
            fee = sp.split_tokens(params.gross, self.data.fee_bps, 10_000)
            return sp.record(
                receiver=rate.receiver, royalty=royalty, fee=fee, proceeds=params.gross - royalty - fee
            )

        # The token transfer and the payouts are written out in buy and
        # accept_offer rather than shared: SmartPy's private functions cannot
        # emit operations reliably inside loops and branches, and inlining
        # also saves a lambda call per sale.

        @sp.private(with_storage="read-only")
        def only_admin(self):
            assert sp.sender == self.data.admin, "NOT_ADMIN"

        # ----------------------------------------------------------- listings

        @sp.entrypoint
        def list_token(self, fa2, token_id, price, amount, expiry):
            sp.cast(expiry, sp.option[sp.timestamp])
            assert not self.data.paused, "PAUSED"
            assert sp.amount == sp.mutez(0), "NO_TEZ_EXPECTED"
            _ = self.collection_of(fa2)
            assert price > sp.mutez(0), "ZERO_PRICE"
            assert amount > 0, "ZERO_AMOUNT"
            if expiry.is_some():
                assert expiry.unwrap_some() > sp.now, "EXPIRED"
            listing_id = self.data.next_listing_id
            self.data.listings[listing_id] = sp.record(
                fa2=fa2, token_id=token_id, seller=sp.sender, price=price, amount=amount, expiry=expiry
            )
            self.data.next_listing_id += 1
            sp.emit(
                sp.record(listing_id=listing_id, fa2=fa2, token_id=token_id, seller=sp.sender, price=price, amount=amount, expiry=expiry),
                tag="list",
            )

        @sp.entrypoint
        def cancel(self, listing_id):
            assert listing_id in self.data.listings, "NO_LISTING"
            listing = self.data.listings[listing_id]
            assert sp.sender == listing.seller or sp.sender == self.data.admin, "NOT_SELLER"
            del self.data.listings[listing_id]
            sp.emit(sp.record(listing_id=listing_id), tag="cancel")

        @sp.entrypoint
        def buy(self, purchases):
            """Buy one or more listings in one operation (a cart or a sweep)."""
            sp.cast(purchases, list[mtypes.purchase])
            assert not self.data.paused, "PAUSED"
            total = sp.mutez(0)
            for p in purchases:
                assert p.listing_id in self.data.listings, "NO_LISTING"
                listing = self.data.listings[p.listing_id]
                assert p.amount > 0, "ZERO_AMOUNT"
                assert p.amount <= listing.amount, "NOT_ENOUGH_UNITS"
                assert sp.sender != listing.seller, "OWN_LISTING"
                if listing.expiry.is_some():
                    assert listing.expiry.unwrap_some() > sp.now, "EXPIRED"
                _ = self.collection_of(listing.fa2)
                gross = sp.mul(listing.price, p.amount)
                total += gross
                # Fails the whole purchase if the seller revoked the approval
                # or no longer holds the token.
                fa2 = sp.contract(mtypes.fa2_transfer, listing.fa2, entrypoint="transfer").unwrap_some(error="NOT_FA2")
                sp.transfer(
                    [sp.record(from_=listing.seller, txs=[sp.record(to_=sp.sender, token_id=listing.token_id, amount=p.amount)])],
                    sp.mutez(0),
                    fa2,
                )
                cut = self.split(sp.record(fa2=listing.fa2, token_id=listing.token_id, gross=gross))
                if cut.royalty > sp.mutez(0):
                    sp.send(cut.receiver, cut.royalty)
                if cut.fee > sp.mutez(0):
                    sp.send(self.data.treasury, cut.fee)
                if cut.proceeds > sp.mutez(0):
                    sp.send(listing.seller, cut.proceeds)
                left = sp.as_nat(listing.amount - p.amount)
                if left == 0:
                    del self.data.listings[p.listing_id]
                else:
                    self.data.listings[p.listing_id].amount = left
                sp.emit(sp.record(listing_id=p.listing_id, buyer=sp.sender, amount=p.amount, price=listing.price), tag="buy")
            assert sp.amount == total, "WRONG_AMOUNT"

        # ------------------------------------------------------------- offers

        @sp.entrypoint
        def offer(self, fa2, token_id, token_ids, criteria, expiry):
            """Bid sp.amount on one token, on any of token_ids, or on any token of the collection.

            `criteria` says in words how token_ids was chosen ("Material: Jade"); it is only
            put in the event.
            """
            sp.cast(token_id, sp.option[sp.nat])
            sp.cast(token_ids, sp.set[sp.nat])
            sp.cast(criteria, sp.string)
            sp.cast(expiry, sp.option[sp.timestamp])
            assert not self.data.paused, "PAUSED"
            _ = self.collection_of(fa2)
            assert sp.amount > sp.mutez(0), "ZERO_PRICE"
            assert token_id.is_none() or sp.len(token_ids) == 0, "ONE_TARGET"
            assert sp.len(token_ids) <= 500, "TOO_MANY_TOKENS"
            assert sp.len(criteria) <= 100, "CRITERIA_TOO_LONG"
            if expiry.is_some():
                assert expiry.unwrap_some() > sp.now, "EXPIRED"
            offer_id = self.data.next_offer_id
            self.data.offers[offer_id] = sp.record(
                fa2=fa2, token_id=token_id, token_ids=token_ids, bidder=sp.sender, price=sp.amount, expiry=expiry
            )
            self.data.next_offer_id += 1
            sp.emit(
                sp.record(
                    offer_id=offer_id,
                    fa2=fa2,
                    token_id=token_id,
                    token_ids=token_ids,
                    criteria=criteria,
                    bidder=sp.sender,
                    price=sp.amount,
                    expiry=expiry,
                ),
                tag="offer",
            )

        @sp.entrypoint
        def cancel_offer(self, offer_id):
            """Return the bid to the bidder. Works while paused and after expiry."""
            assert offer_id in self.data.offers, "NO_OFFER"
            o = self.data.offers[offer_id]
            assert sp.sender == o.bidder or sp.sender == self.data.admin, "NOT_BIDDER"
            del self.data.offers[offer_id]
            sp.send(o.bidder, o.price)
            sp.emit(sp.record(offer_id=offer_id), tag="cancel_offer")

        @sp.entrypoint
        def accept_offer(self, offer_id, token_id):
            """The token's owner sells it to the bidder. This contract must be their operator."""
            assert not self.data.paused, "PAUSED"
            assert offer_id in self.data.offers, "NO_OFFER"
            o = self.data.offers[offer_id]
            if o.token_id.is_some():
                assert o.token_id.unwrap_some() == token_id, "WRONG_TOKEN"
            if sp.len(o.token_ids) > 0:
                assert token_id in o.token_ids, "WRONG_TOKEN"
            if o.expiry.is_some():
                assert o.expiry.unwrap_some() > sp.now, "EXPIRED"
            assert sp.sender != o.bidder, "OWN_OFFER"
            _ = self.collection_of(o.fa2)
            del self.data.offers[offer_id]
            fa2 = sp.contract(mtypes.fa2_transfer, o.fa2, entrypoint="transfer").unwrap_some(error="NOT_FA2")
            sp.transfer(
                [sp.record(from_=sp.sender, txs=[sp.record(to_=o.bidder, token_id=token_id, amount=1)])],
                sp.mutez(0),
                fa2,
            )
            cut = self.split(sp.record(fa2=o.fa2, token_id=token_id, gross=o.price))
            if cut.royalty > sp.mutez(0):
                sp.send(cut.receiver, cut.royalty)
            if cut.fee > sp.mutez(0):
                sp.send(self.data.treasury, cut.fee)
            if cut.proceeds > sp.mutez(0):
                sp.send(sp.sender, cut.proceeds)
            sp.emit(sp.record(offer_id=offer_id, seller=sp.sender, token_id=token_id), tag="accept_offer")

        # -------------------------------------------------------------- admin

        @sp.entrypoint
        def set_collection(self, fa2, royalty_receiver, royalty_bps, per_token, active):
            self.only_admin()
            assert royalty_bps <= 2_500, "ROYALTY_TOO_HIGH"
            self.data.collections[fa2] = sp.record(
                royalty_receiver=royalty_receiver, royalty_bps=royalty_bps, per_token=per_token, active=active
            )
            sp.emit(
                sp.record(fa2=fa2, royalty_receiver=royalty_receiver, royalty_bps=royalty_bps, per_token=per_token, active=active),
                tag="collection",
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
        def get_listing(self, listing_id):
            return self.data.listings.get_opt(listing_id)

        @sp.onchain_view
        def get_offer(self, offer_id):
            return self.data.offers.get_opt(offer_id)
