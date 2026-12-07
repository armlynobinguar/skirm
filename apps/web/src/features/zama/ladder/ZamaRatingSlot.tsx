'use client';
// Mounts "Your private rating" only when NEXT_PUBLIC_ZAMA_ENABLED is on; the card (ethers, the ABI,
// the relayer SDK loader) is code-split so the profile bundle is unchanged when it is off.
import dynamic from 'next/dynamic';
import { zamaConfig } from '@/lib/zama/config';

const PrivateRating = dynamic(() => import('./PrivateRating').then((m) => m.PrivateRating), { ssr: false });

export function ZamaRatingSlot() {
  return zamaConfig.enabled ? <PrivateRating /> : null;
}
