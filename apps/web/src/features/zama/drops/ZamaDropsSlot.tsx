'use client';
// Mounts the "Drops 🔒" shelf only when NEXT_PUBLIC_ZAMA_ENABLED is on. The shelf (ethers, the ABI,
// the relayer SDK) is code-split so the style editor's bundle is unchanged when it is off.
import dynamic from 'next/dynamic';
import { zamaConfig } from '@/lib/zama/config';

const DropsShelf = zamaConfig.enabled ? dynamic(() => import('./DropsShelf').then((m) => m.DropsShelf), { ssr: false }) : null;

export function ZamaDropsSlot() {
  return DropsShelf ? <DropsShelf /> : null;
}
