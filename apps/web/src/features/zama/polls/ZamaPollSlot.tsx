'use client';
// Mounts the "Community vote 🔒" panel on the Exchange only when NEXT_PUBLIC_ZAMA_ENABLED is on and
// SealedPolls is deployed. The component (ethers, ABI, relayer) is code-split and its loader only
// exists with the flag on, so the Exchange is unchanged when it is off.
import dynamic from 'next/dynamic';
import { zamaConfig } from '@/lib/zama/config';

const on = zamaConfig.enabled && !!zamaConfig.contracts.polls;
const CommunityVote = on ? dynamic(() => import('./CommunityVote').then((m) => m.CommunityVote), { ssr: false }) : null;

/** This week's sealed "Skill of the week" vote (or last week's result until the new one opens). */
export function ZamaCommunityVoteSlot() {
  if (!CommunityVote) return null;
  return <CommunityVote />;
}
