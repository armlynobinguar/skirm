'use client';
// One achievement's Sepolia badge on the achievements card: the "Badge 🔒 on Sepolia" chip (linked
// to the explorer) and "Reveal the stat". Loaded through ZamaBadgeSlot only with Zama on.
import type { AchievementBadge } from '@/lib/api/types';
import { BadgeStat } from './BadgeStat';
import { badgeExplorerUrl } from './badges';
import s from './badges.module.css';

export interface ZamaBadgeProps {
  achievementId: string;
  badge: AchievementBadge;
}

export function ZamaBadge({ achievementId, badge }: ZamaBadgeProps) {
  if (badge.status === 'pending') {
    return (
      <span className={s.pending} data-testid={`achievement-${achievementId}-badge`}>
        Minting on Sepolia…
      </span>
    );
  }
  const href = badgeExplorerUrl(badge);
  const label = 'Badge 🔒 on Sepolia';
  return (
    <>
      {href ? (
        <a className={s.chip} href={href} target="_blank" rel="noreferrer" data-testid={`achievement-${achievementId}-badge`}>
          {label}
        </a>
      ) : (
        <span className={s.chip} data-testid={`achievement-${achievementId}-badge`}>
          {label}
        </span>
      )}
      {badge.owner ? <BadgeStat achievementId={achievementId} owner={badge.owner} /> : null}
    </>
  );
}
