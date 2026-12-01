// Confidential skill royalties (Zama FHEVM, packages/fhevm SkillRoyalties.sol), in plain TypeScript:
// the contract's tiers, default rates and limits, and which equipped skills of a winning crew earn
// their writer a royalty. It has no runtime imports (packages/fhevm's Hardhat tests load it as
// CommonJS). The skill reference is the same one SkillAuction uses (`skillRefPreimage` in
// sealed-auction.ts, hashed with keccak256 by the caller).

/** Accrual tiers, by the contract's tier index: what kind of ranked win earned the royalty. */
export const ROYALTY_TIERS = ['ranked', 'sealed'] as const;
export type RoyaltyTier = (typeof ROYALTY_TIERS)[number];

/** The contract's tier index for a ranked win: 1 when both crews were sealed on SkirmMatch, else 0. */
export function royaltyTierIndex(sealed: boolean): number {
  return sealed ? 1 : 0;
}

/** cSKIRM base units (6 decimals). */
const UNIT = 1_000_000n;

/**
 * Default per-win base rates in cSKIRM base units, by tier (the deploy script's ROYALTY_RATES
 * default). The owner can replace them with sealed rates nobody else can read.
 */
export const ROYALTY_DEFAULT_RATES: readonly [bigint, bigint] = [1n * UNIT, 2n * UNIT];

/**
 * Each accrual adds an encrypted random bonus in 0 .. ROYALTY_JITTER - 1 base units (about 0.26
 * cSKIRM at most) on top of the tier rate, so the count of public accruals never adds up to a
 * writer's exact earnings. A power of two (FHE.randEuint64 takes one as its bound).
 */
export const ROYALTY_JITTER = 1n << 18n;

/** Most accruals one `accrue` call takes (one ranked win: three agents with a few skills each). */
export const ROYALTY_MAX_BATCH = 8;

/** A skill version as the match recorded it, with what the server knows about it. */
export interface RoyaltySkill {
  skillId: string;
  version: number;
  /** The account that wrote the skill. */
  writerId: string;
  /** The free starter skill: never earns a royalty. */
  accountBound: boolean;
  /** 'draft' versions are private and never earn; minted (or listed) ones do. */
  status: string;
}

/**
 * The equipped skills of a winning crew that earn their writer a royalty, de-duplicated by version:
 * minted, not a starter, and not written by the player who won with it (no royalty to yourself).
 * At most ROYALTY_MAX_BATCH, in crew order.
 */
export function royaltyEarners<T extends RoyaltySkill>(skills: readonly T[], winnerId: string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const s of skills) {
    const key = `${s.skillId}:${s.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (s.accountBound || s.status === 'draft' || s.writerId === winnerId) continue;
    out.push(s);
    if (out.length >= ROYALTY_MAX_BATCH) break;
  }
  return out;
}
