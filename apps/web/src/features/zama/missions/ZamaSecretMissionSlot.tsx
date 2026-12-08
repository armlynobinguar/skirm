'use client';
// Mounts the secret mission card only when NEXT_PUBLIC_ZAMA_ENABLED is on. The card (ethers, the
// ABI and later the relayer SDK) is code-split so the home bundle is unchanged when it is off.
import dynamic from 'next/dynamic';
import { zamaConfig } from '@/lib/zama/config';

const SecretMissionCard = dynamic(() => import('./SecretMissionCard').then((m) => m.SecretMissionCard), { ssr: false });

export function ZamaSecretMissionSlot() {
  return zamaConfig.enabled ? <SecretMissionCard /> : null;
}
