// Earned cosmetic drops (Zama FHEVM, packages/fhevm CosmeticDrops.sol), in plain TypeScript: the odds
// table the contract publishes, the roll → rarity mapping it evaluates under FHE (run here on
// plaintexts, for the web, the server and anyone checking a drop), the milestone that earns a drop,
// and which catalog items each rarity can grant. Drops are earned by playing, never bought.
// No runtime imports (packages/fhevm's Hardhat tests load it as CommonJS); the shared tests check
// every item id below exists in the catalog (cosmetics.ts).

/** Rarity tiers by the contract's index. */
export const DROP_RARITIES = ['Common', 'Rare', 'Epic', 'Legendary'] as const;
export type DropRarityName = (typeof DROP_RARITIES)[number];

/**
 * Odds out of 256: the contract draws one uniform 8-bit roll (FHE.randEuint8, 0..255) per drop and
 * rarity i covers DROP_WEIGHTS[i] consecutive rolls. Same numbers as CosmeticDrops.WEIGHT_*.
 */
export const DROP_WEIGHTS = [160, 64, 24, 8] as const;
export const DROP_ROLLS = 256;

/** The first roll of each rarity above Common (CosmeticDrops.RARE_FROM, EPIC_FROM, LEGENDARY_FROM). */
export const DROP_THRESHOLDS = [160, 224, 248] as const;

/** A drop is earned on every DROP_MILESTONE_WINS-th ranked win (5th, 10th, 15th, ...). */
export const DROP_MILESTONE_WINS = 5;

/** CosmeticDrops.Status by index. */
export const DROP_STATUSES = ['none', 'sealed', 'opening', 'claimed'] as const;
export type DropStatus = (typeof DROP_STATUSES)[number];

export function dropStatus(v: number | bigint): DropStatus {
  return DROP_STATUSES[Number(v)] ?? 'none';
}

/** The rarity index of a roll (0..255), exactly as CosmeticDrops.rarityOf and its FHE select chain. */
export function dropRarityOf(roll: number | bigint): number {
  const r = Number(roll);
  if (!Number.isInteger(r) || r < 0 || r >= DROP_ROLLS) throw new RangeError(`roll ${String(roll)} is not 0..255`);
  let rarity = 0;
  for (const t of DROP_THRESHOLDS) if (r >= t) rarity++;
  return rarity;
}

export function dropRarityName(index: number | bigint): DropRarityName | null {
  return DROP_RARITIES[Number(index)] ?? null;
}

/** The odds table as the UI shows it: name, weight out of 256, and a percentage to one decimal. */
export function dropOdds(): { rarity: DropRarityName; weight: number; percent: string }[] {
  return DROP_RARITIES.map((rarity, i) => ({
    rarity,
    weight: DROP_WEIGHTS[i]!,
    percent: `${((DROP_WEIGHTS[i]! / DROP_ROLLS) * 100).toFixed(1).replace(/\.0$/, '')}%`,
  }));
}

/** Whether a ranked win count earns a drop (the count after the win is stored). */
export function isDropMilestone(rankedWins: number): boolean {
  return Number.isInteger(rankedWins) && rankedWins > 0 && rankedWins % DROP_MILESTONE_WINS === 0;
}

/**
 * The text whose keccak256 is a drop's on-chain id. One id per account and milestone, so a retried
 * grant can never give a second drop for the same milestone (the contract refuses a known id).
 */
export function dropIdPreimage(accountId: string, rankedWins: number): string {
  return `skirm-drop:${accountId}:ranked-wins:${rankedWins}`;
}

/** Which catalog items (palette and equippable, by id) each rarity can grant. */
export const DROP_POOL: readonly (readonly string[])[] = [
  ['hair_platinum', 'hair_violet', 'outfit_obsidian', 'trail_ripple'],
  ['outfit_neon', 'plate_holo', 'trail_spark', 'skin_glacier'],
  ['outfit_gold', 'skin_ember', 'plate_gold'],
  ['skin_toxic', 'trail_comet'],
];

/**
 * The item a claimed drop grants: one the player does not own yet, of the drop's rarity, chosen by
 * the drop id (a keccak hash, so a fixed and checkable pick). When every item of that rarity is
 * owned it moves up a rarity, then down; null when the player owns the whole pool.
 */
export function pickDropItem(rarity: number, owned: Iterable<string>, dropId: string): string | null {
  const have = new Set(owned);
  const order = [rarity];
  for (let r = rarity + 1; r < DROP_POOL.length; r++) order.push(r);
  for (let r = rarity - 1; r >= 0; r--) order.push(r);
  const n = BigInt(dropId);
  for (const r of order) {
    const free = (DROP_POOL[r] ?? []).filter((id) => !have.has(id));
    if (free.length) return free[Number(n % BigInt(free.length))]!;
  }
  return null;
}

/** cosmetics_owned.source of an item a drop granted. */
export const dropSource = (dropId: string): string => `drop:${dropId.toLowerCase()}`;
