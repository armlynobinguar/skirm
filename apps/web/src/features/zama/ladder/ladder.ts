// PrivateLadder calls the "Your private rating" card makes: the caller's encrypted rating handle, its
// public record (registered, revealed tier) and joining the ladder.
import { PrivateLadderAbi } from '@skirm/fhevm/generated';
import { LADDER_TIERS } from '@skirm/shared';
import { Contract, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import type { Hex } from '@/lib/zama/fhe';
import { trackTx } from '@/lib/zama/steps';

export function ladderAddress(): HexAddress | null {
  return zamaConfig.contracts.ladder ?? null;
}

export interface LadderRecord {
  registered: boolean;
  /** The last revealed tier index (0 Bronze .. 5 Master). */
  tier: number;
}

/** The calls the card makes (an interface, so tests fake it). */
export interface LadderApi {
  player(address: string): Promise<LadderRecord>;
  /** The encrypted rating handle (all zeros before joining). */
  ratingOf(address: string): Promise<Hex>;
  /** Sends register() and waits for it; returns the tx hash. */
  register(): Promise<string>;
}

export function ladderApi(runner: ContractRunner, address: string): LadderApi {
  const c = new Contract(address, PrivateLadderAbi, runner);
  return {
    player: async (a) => {
      const p = (await c.getFunction('playerOf')(a)) as { registered: boolean; tier: bigint | number };
      return { registered: p.registered, tier: Number(p.tier) };
    },
    ratingOf: async (a) => (await c.getFunction('ratingOf')(a)) as Hex,
    register: async () => {
      const { tx } = await trackTx(() => c.getFunction('register')() as Promise<{ hash: string; wait: () => Promise<unknown> }>);
      return tx.hash;
    },
  };
}

/** "Silver" for tier index 1; "Unranked" out of range. */
export function tierName(tier: number): string {
  return LADDER_TIERS[tier]?.name ?? 'Unranked';
}
