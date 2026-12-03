// Soulbound achievement badges on Zama (packages/fhevm SkirmBadges.sol), in plain TypeScript: the
// public badge id and the bounds of the encrypted stat. It has no runtime imports (packages/fhevm's
// Hardhat tests load it as CommonJS); the keccak256 of `badgeIdPreimage` is taken by the caller
// (ethers `id()` on the server and the web).

/** The stat is an euint32 on chain. */
export const MAX_BADGE_STAT = 2 ** 32 - 1;

/**
 * The string whose keccak256 (UTF-8) is an achievement's on-chain `badgeId`. Public on purpose:
 * anyone can map a badge to its achievement; only the number behind it is sealed.
 */
export function badgeIdPreimage(achievementId: string): string {
  if (!/^[a-z0-9_]+$/.test(achievementId)) throw new Error('achievementId must be lower-case letters, digits and _');
  return `skirm-badge:${achievementId}`;
}

/** A stat as the contract takes it: a whole number clamped to 0..MAX_BADGE_STAT. */
export function badgeStatValue(stat: number): number {
  if (!Number.isFinite(stat) || stat <= 0) return 0;
  return Math.min(MAX_BADGE_STAT, Math.floor(stat));
}
