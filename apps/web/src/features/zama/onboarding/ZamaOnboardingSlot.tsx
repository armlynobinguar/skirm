'use client';
// Mounts "Get started on Sepolia" only when NEXT_PUBLIC_ZAMA_ENABLED is on. The checklist (ethers,
// ABI) is code-split so the landing and credits bundles are unchanged when it is off.
import dynamic from 'next/dynamic';
import { zamaConfig } from '@/lib/zama/config';
import type { GetStartedOnSepoliaProps } from './GetStartedOnSepolia';

const GetStartedOnSepolia = dynamic(() => import('./GetStartedOnSepolia').then((m) => m.GetStartedOnSepolia), { ssr: false });

export function ZamaOnboardingSlot(props: GetStartedOnSepoliaProps) {
  return zamaConfig.enabled ? <GetStartedOnSepolia {...props} /> : null;
}
