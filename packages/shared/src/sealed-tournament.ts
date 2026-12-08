// Sealed tournament seeding (Zama FHEVM, packages/fhevm SealedTournament.sol), in plain TypeScript:
// how the seed the contract draws after registration closes turns into the bracket, the prize split
// it pays in cSKIRM, and the check behind the web's "Recompute bracket". The contract runs the same
// shuffle (`SealedTournament.shuffle`) when the seed is revealed, and the Hardhat tests compare the
// two. It has no runtime imports (packages/fhevm's Hardhat tests load it as CommonJS); keccak256 is
// taken by the caller (ethers on the server and the web).

/** SealedTournament.Status, by index. */
export const SEALED_TOURNAMENT_STATUSES = ['none', 'open', 'seeding', 'running', 'done', 'cancelled'] as const;
export type SealedTournamentStatus = (typeof SEALED_TOURNAMENT_STATUSES)[number];

/** The contract status name for a numeric status (unknown values read as 'none'). */
export function sealedTournamentStatus(n: number | bigint): SealedTournamentStatus {
  return SEALED_TOURNAMENT_STATUSES[Number(n)] ?? 'none';
}

export const SEALED_TOURNAMENT = {
  /** The champion's share of the prize pool in basis points (SealedTournament.WINNER_BPS); the runner-up gets the rest. */
  winnerBps: 7000,
  /** cSKIRM base units per whole cSKIRM (6 decimals). */
  unit: 1_000_000,
  /** Largest entry fee, in whole cSKIRM (SealedTournament.MAX_ENTRY_FEE / unit). */
  maxEntryFee: 100_000,
  /** How long registration stays open on chain when the api creates a sealed tournament. */
  registrationMs: 7 * 24 * 60 * 60_000,
} as const;

const MASK64 = (1n << 64n) - 1n;

/**
 * splitmix64 over a 64-bit seed: each call advances the state by the golden-ratio constant and
 * returns the mixed value. Chosen because it is a handful of 64-bit multiplies and shifts, which
 * Solidity does in `unchecked` uint64 arithmetic with the same wrap-around as this BigInt code.
 */
export function splitmix64(seed: bigint | string): () => bigint {
  let state = BigInt(seed);
  if (state < 0n || state > MASK64) throw new RangeError('seed must be a uint64');
  return () => {
    state = (state + 0x9e3779b97f4a7c15n) & MASK64;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return z ^ (z >> 31n);
  };
}

/**
 * The bracket order for `n` entrants: a Fisher-Yates shuffle of the registration indices 0..n-1
 * driven by splitmix64(seed). For i from n-1 down to 1 it swaps i with `next() mod (i + 1)`.
 * Position p of the result is the entrant at bracket position p: positions 2k and 2k+1 meet in
 * first-round match k. (The modulo bias is below 2^-59 for n <= 16.)
 */
export function sealedBracketOrder(seed: bigint | string, n: number): number[] {
  if (!Number.isInteger(n) || n < 0 || n > 255) throw new RangeError('n must be 0..255');
  const next = splitmix64(seed);
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Number(next() % BigInt(i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/** The entrants (in registration order, as the contract lists them) in bracket order. */
export function sealedBracket<T>(seed: bigint | string, entrants: readonly T[]): T[] {
  return sealedBracketOrder(seed, entrants.length).map((i) => entrants[i]!);
}

/**
 * The prize split the contract pays when the final is recorded, in cSKIRM base units: the champion
 * gets winnerBps of the pool (floored) and the runner-up the rest. A runner-up whose entry never
 * arrived gets nothing and the champion takes the whole pool.
 */
export function sealedPrizeSplit(pool: bigint, runnerUpPaid = true): { champion: bigint; runnerUp: bigint } {
  if (pool < 0n) throw new RangeError('pool must be >= 0');
  if (!runnerUpPaid) return { champion: pool, runnerUp: 0n };
  const champion = (pool * BigInt(SEALED_TOURNAMENT.winnerBps)) / 10_000n;
  return { champion, runnerUp: pool - champion };
}

/** Whole cSKIRM as base units. */
export const cskirmUnits = (whole: number): bigint => BigInt(Math.round(whole * SEALED_TOURNAMENT.unit));

export interface BracketCheck {
  ok: boolean;
  /** The bracket recomputed from the seed (addresses, lower-cased). */
  expected: string[];
  /** Bracket positions where the published bracket differs. */
  mismatches: number[];
}

/**
 * "Recompute bracket": shuffles the on-chain entrant list with the revealed seed and compares it with
 * the bracket the contract (or the api) published. Addresses compare case-insensitively.
 */
export function checkSealedBracket(seed: bigint | string, entrants: readonly string[], published: readonly string[]): BracketCheck {
  const expected = sealedBracket(seed, entrants.map((a) => a.toLowerCase()));
  const got = published.map((a) => a.toLowerCase());
  const mismatches: number[] = [];
  for (let i = 0; i < Math.max(expected.length, got.length); i++) if (expected[i] !== got[i]) mismatches.push(i);
  return { ok: mismatches.length === 0, expected, mismatches };
}
