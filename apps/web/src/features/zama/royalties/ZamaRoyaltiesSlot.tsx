'use client';
// Mounts the writer's royalties card in My skills and the skill editor only when
// NEXT_PUBLIC_ZAMA_ENABLED is on (the card renders nothing until SkillRoyalties is deployed). The card
// (ethers, ABI, relayer) is code-split and its loader only exists with the flag on, so the skill
// screens are unchanged when it is off.
import dynamic from 'next/dynamic';
import { zamaConfig } from '@/lib/zama/config';
import type { SkillRoyaltiesProps } from './SkillRoyalties';

const SkillRoyalties = zamaConfig.enabled ? dynamic(() => import('./SkillRoyalties').then((m) => m.SkillRoyalties), { ssr: false }) : null;

export function ZamaRoyaltiesSlot(props: SkillRoyaltiesProps) {
  if (!SkillRoyalties || !zamaConfig.enabled) return null;
  return <SkillRoyalties {...props} />;
}
