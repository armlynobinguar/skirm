'use client';
// Mounts the Zama status chip only when NEXT_PUBLIC_ZAMA_ENABLED is on, code-split so the top bar
// bundle is unchanged when it is off.
import dynamic from 'next/dynamic';
import { zamaConfig } from '@/lib/zama/config';

const ZamaStatusChip = dynamic(() => import('./ZamaStatusChip').then((m) => m.ZamaStatusChip), { ssr: false });

export function ZamaStatusSlot() {
  return zamaConfig.enabled ? <ZamaStatusChip /> : null;
}
