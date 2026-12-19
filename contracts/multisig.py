"""The multisig that administers the other contracts.

A signer proposes a lambda (any list of operations), which counts as their
approval. Once enough signers approve, any signer can execute it, until it
expires. Signers and the threshold only change through an executed proposal,
since `configure` accepts calls from this contract alone.

A change of signers makes every earlier proposal void, so approvals by someone
who has since been removed can never carry one.
"""

import smartpy as sp


@sp.module
def msig_types():
    action: type = sp.lambda_(sp.unit, sp.unit, with_operations=True)
    proposal: type = sp.record(action=action, note=sp.string, approvals=sp.set[sp.address], expiry=sp.timestamp)


@sp.module
def multisig():
    import msig_types

    class Multisig(sp.Contract):
        def __init__(self, signers, threshold, metadata):
            assert threshold > 0 and threshold <= sp.len(signers), "BAD_THRESHOLD"
            self.data.signers = sp.cast(signers, sp.set[sp.address])
            self.data.threshold = threshold
            self.data.next_id = sp.nat(1)
            self.data.valid_from = sp.nat(1)  # proposals below this id are void
            self.data.proposals = sp.cast(sp.big_map(), sp.big_map[sp.nat, msig_types.proposal])
            self.data.metadata = metadata

        @sp.private(with_storage="read-only")
        def only_signer(self):
            assert sp.sender in self.data.signers, "NOT_SIGNER"

        @sp.entrypoint
        def default(self):
            """Accept tez, for example royalties or a fee."""
            pass

        @sp.entrypoint
        def propose(self, action, note):
            sp.cast(action, msig_types.action)
            self.only_signer()
            assert sp.amount == sp.mutez(0), "NO_TEZ_EXPECTED"
            id_ = self.data.next_id
            self.data.next_id += 1
            self.data.proposals[id_] = sp.record(action=action, note=note, approvals={sp.sender}, expiry=sp.add_days(sp.now, 14))
            sp.emit(sp.record(id=id_, signer=sp.sender, note=note), tag="propose")

        @sp.entrypoint
        def approve(self, id, approved):
            """Approve a proposal, or take the approval back."""
            self.only_signer()
            assert id >= self.data.valid_from and id in self.data.proposals, "NO_PROPOSAL"
            assert sp.now < self.data.proposals[id].expiry, "EXPIRED"
            if approved:
                self.data.proposals[id].approvals.add(sp.sender)
            else:
                self.data.proposals[id].approvals.remove(sp.sender)
            sp.emit(sp.record(id=id, signer=sp.sender, approved=approved), tag="approve")

        @sp.entrypoint
        def execute(self, id):
            self.only_signer()
            assert id >= self.data.valid_from and id in self.data.proposals, "NO_PROPOSAL"
            p = self.data.proposals[id]
            assert sp.now < p.expiry, "EXPIRED"
            assert sp.len(p.approvals) >= self.data.threshold, "NOT_ENOUGH_APPROVALS"
            del self.data.proposals[id]  # runs once
            sp.emit(sp.record(id=id, signer=sp.sender), tag="execute")
            p.action()

        @sp.entrypoint
        def configure(self, signers, threshold):
            sp.cast(signers, sp.set[sp.address])
            assert sp.sender == sp.self_address, "ONLY_BY_PROPOSAL"
            assert threshold > 0 and threshold <= sp.len(signers), "BAD_THRESHOLD"
            self.data.signers = signers
            self.data.threshold = threshold
            self.data.valid_from = self.data.next_id
            sp.emit(sp.record(signers=signers, threshold=threshold), tag="configure")

        @sp.onchain_view
        def get_signers(self):
            return sp.record(signers=self.data.signers, threshold=self.data.threshold)
