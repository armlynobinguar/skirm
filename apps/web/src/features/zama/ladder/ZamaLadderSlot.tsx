'use client';
// Mounts "My rank" on the private ladder only when NEXT_PUBLIC_ZAMA_ENABLED is on and PrivateLadder
// is deployed. The card (ethers, ABI, relayer) is code-split and its loader only exists with the flag
// on, so Leaderboards is unchanged when it is off.
import dynamic from 'next/dynamic';
import { zamaConfig } from '@/lib/zama/config';

const on = zamaConfig.enabled && !!zamaConfig.contracts.ladder;
const MyRank = on ? dynamic(() => import('./MyRank').then((m) => m.MyRank), { ssr: false }) : null;

/** "My rank 🔒" above the leaderboards. */
export function ZamaLadderSlot() {
  if (!MyRank) return null;
  return <MyRank />;
}
