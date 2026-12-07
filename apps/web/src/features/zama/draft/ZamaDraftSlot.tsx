'use client';
// Mounts the sealed-draft panel on the draft-mode ban screen only when NEXT_PUBLIC_ZAMA_ENABLED is
// on and there is a real rival (practice has none). The panel (ethers, ABI, relayer SDK) is
// code-split and its loader only exists with the flag on, so the draft bundle and flow are unchanged
// when it is off. ZamaDraftProof is the "✓ revealed on Sepolia" link next to sealed bans.
import dynamic from 'next/dynamic';
import { zamaConfig } from '@/lib/zama/config';
import type { V2MatchView } from '@/features/v2/v2Store';
import { draftProofTx } from './proofs';

const SealedDraftPanel = zamaConfig.enabled ? dynamic(() => import('./SealedDraftPanel').then((m) => m.SealedDraftPanel), { ssr: false }) : null;

export function ZamaDraftSlot({ view }: { view: V2MatchView }) {
  if (!SealedDraftPanel || !zamaConfig.enabled || view.practice || view.watch) return null;
  return <SealedDraftPanel view={view} />;
}

/**
 * The proof a sealed draft's bans were revealed on chain: this tab's finalizeReveal transaction when
 * it sent it, else SealedDraft's page (its PicksRevealed events). Nothing with the flag off or no
 * contract configured.
 */
export function ZamaDraftProof({ matchId }: { matchId: string }) {
  const contract = zamaConfig.contracts.draft;
  if (!zamaConfig.enabled || !contract) return null;
  const tx = draftProofTx(matchId);
  const href = tx ? `${zamaConfig.explorerUrl}/tx/${tx}` : `${zamaConfig.explorerUrl}/address/${contract}#events`;
  return (
    <a href={href} target="_blank" rel="noreferrer" data-testid="zama-draft-proof-link">
      ✓ revealed on Sepolia
    </a>
  );
}
