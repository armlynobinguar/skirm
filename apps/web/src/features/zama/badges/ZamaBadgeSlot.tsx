'use client';
// Mounts an achievement's Sepolia badge only when NEXT_PUBLIC_ZAMA_ENABLED is on and SkirmBadges is
// deployed. The badge UI (ethers, ABI, the relayer SDK) is code-split, so the account page bundle is
// unchanged when it is off.
import dynamic from 'next/dynamic';
import type { ZamaBadgeProps } from './ZamaBadge';
import { zamaBadgesOn } from './enabled';

const ZamaBadge = zamaBadgesOn() ? dynamic(() => import('./ZamaBadge').then((m) => m.ZamaBadge), { ssr: false }) : null;

export function ZamaBadgeSlot(props: ZamaBadgeProps) {
  return ZamaBadge ? <ZamaBadge {...props} /> : null;
}
