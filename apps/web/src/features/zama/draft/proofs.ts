// The finalizeReveal transaction of each sealed draft this tab revealed, by match id, so the ban list
// (draft screen and debrief) can link the exact proof. Kept apart from sealedDraft.ts so the ban list
// does not pull ethers into the draft bundle.
const proofs = new Map<string, string>();

export function rememberDraftProof(matchId: string, txHash: string): void {
  proofs.set(matchId, txHash);
}

export function draftProofTx(matchId: string): string | null {
  return proofs.get(matchId) ?? null;
}
