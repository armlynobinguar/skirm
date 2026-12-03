'use client';
// Mounts the season prize card on the Leaderboards only when NEXT_PUBLIC_ZAMA_ENABLED is on and
// SeasonPrizes is deployed (or NEXT_PUBLIC_ZAMA_PRIZES_ADDRESS is set). The component (ethers, ABI,
// relayer) is code-split and its loader only exists with the flag on, so the board is unchanged
// when it is off.
import dynamic from 'next/dynamic';
import { zamaConfig } from '@/lib/zama/config';
import type { SeasonPrizePoolProps } from './SeasonPrizePool';

const on = zamaConfig.enabled && !!zamaConfig.contracts.prizes;
const SeasonPrizePool = on ? dynamic(() => import('./SeasonPrizePool').then((m) => m.SeasonPrizePool), { ssr: false }) : null;

/** "Prize pool 🔒 cSKIRM", "Add to the pool" and a winner's "Your prize 🔒 · Reveal". */
export function ZamaSeasonPrizesSlot(props: SeasonPrizePoolProps) {
  if (!SeasonPrizePool) return null;
  return <SeasonPrizePool {...props} />;
}
