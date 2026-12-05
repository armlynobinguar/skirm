// "My rank" on the private ladder (PrivateLadder, packages/fhevm, Sepolia), behind
// NEXT_PUBLIC_ZAMA_ENABLED: the contract calls and the pure helpers the Leaderboards card is built from.
//
// The exact rating is an euint16 the contract allows to the player only (FHE.allow(rating, player)),
// so "Reveal" is a user decryption signed by the player's wallet: the clear value exists only in this
// tab. The tier is different: after a report moves a rating, the contract opens the new tier for
// public decryption (tierPending) and anyone may submit it with the KMS proof (revealTier). The game
// server does that after each match; "Reveal my tier now" lets the player do it without waiting.
import { PrivateLadderAbi } from '@skirm/fhevm/generated';
import { ladderTierName } from '@skirm/shared';
import { Contract, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import { isZeroHandle, publicDecrypt, userDecryptUint, type Hex, type TypedDataSigner } from '@/lib/zama/fhe';
import { trackTx } from '@/lib/zama/steps';
import { ZamaWalletError } from '@/lib/zama/wallet';

/** The PrivateLadder address, or a not_deployed error. */
export function ladderAddress(): HexAddress {
  const address = zamaConfig.contracts.ladder;
  if (!address) {
    throw new ZamaWalletError('not_deployed', 'PrivateLadder is not deployed yet: deploy packages/fhevm to Sepolia or set NEXT_PUBLIC_ZAMA_LADDER_ADDRESS.');
  }
  return address;
}

/** What the card needs about one player: the public record and the two handles. */
export interface MyLadder {
  registered: boolean;
  /** The last revealed tier index (0 Bronze .. 5 Master); the starting tier before any report. */
  tier: number;
  /** A newer tier is computed and waits for revealTier. */
  tierPending: boolean;
  matches: number;
  /** The encrypted rating (zero before registering). Only the player can decrypt it. */
  ratingHandle: Hex;
  /** The latest computed tier (zero before the first rated report). Publicly decryptable. */
  tierHandle: Hex;
}

/** The PrivateLadder calls the card makes (an interface, so tests fake the chain). */
export interface LadderApi {
  me(address: string): Promise<MyLadder>;
  /** Joins the ladder from the connected wallet; returns the tx hash. */
  register(): Promise<string>;
  /** Submits `player`'s pending tier with its KMS proof (anyone may); returns the tx hash. */
  revealTier(player: string, abiEncodedClearValues: Hex, decryptionProof: Hex): Promise<string>;
}

type Tx = { hash: string; wait: () => Promise<unknown> };

/** PrivateLadder through ethers: reads on `runner`, writes signed by it (a JsonRpcSigner). */
export function ladderApi(runner: ContractRunner, address: string = ladderAddress()): LadderApi {
  const c = new Contract(address, PrivateLadderAbi, runner);
  const send = async (fn: string, ...args: unknown[]) => {
    const { tx } = await trackTx(() => c.getFunction(fn)(...args) as Promise<Tx>);
    return tx.hash;
  };
  return {
    async me(who) {
      const [p, rating, tier] = await Promise.all([c.getFunction('playerOf')(who), c.getFunction('ratingOf')(who), c.getFunction('tierHandle')(who)]);
      const player = p as { registered: boolean; tier: bigint; tierPending: boolean; matches: bigint };
      return {
        registered: !!player.registered,
        tier: Number(player.tier),
        tierPending: !!player.tierPending,
        matches: Number(player.matches),
        ratingHandle: rating as Hex,
        tierHandle: tier as Hex,
      };
    },
    register: () => send('register'),
    revealTier: (player, clear, proof) => send('revealTier', player, clear, proof),
  };
}

/** The card's state for a wallet. */
export type RankState =
  /** Not on the ladder: offer to join. */
  | 'unregistered'
  /** Joined, but no rated match reported yet: the starting tier, not one earned. */
  | 'unrated'
  /** A report moved the rating; the new tier waits for revealTier. */
  | 'pending'
  /** The latest tier is public. */
  | 'revealed';

export function rankState(me: Pick<MyLadder, 'registered' | 'tierPending' | 'tierHandle'>): RankState {
  if (!me.registered) return 'unregistered';
  if (me.tierPending) return 'pending';
  return isZeroHandle(me.tierHandle) ? 'unrated' : 'revealed';
}

/** "Gold", or "Tier 7" for an index the shared table does not know. */
export function tierLabel(index: number): string {
  return ladderTierName(index) ?? `Tier ${index}`;
}

/** "No matches yet", "1 match", "12 matches". */
export function matchesLabel(n: number): string {
  if (n === 0) return 'No matches yet';
  return `${n} match${n === 1 ? '' : 'es'}`;
}

/** User-decrypts the player's own rating (only its wallet is allowed the handle). */
export async function revealMyRating(instance: Parameters<typeof userDecryptUint>[0], signer: TypedDataSigner, contract: string, ratingHandle: Hex): Promise<number> {
  if (isZeroHandle(ratingHandle)) throw new Error('Join the ladder first: there is no rating to reveal yet.');
  return Number(await userDecryptUint(instance, signer, { handle: ratingHandle, contractAddress: contract }));
}

/** Public-decrypts `player`'s pending tier through the relayer and submits it with the KMS proof. */
export async function revealTierNow(instance: Parameters<typeof publicDecrypt>[0], api: Pick<LadderApi, 'revealTier'>, player: string, tierHandle: Hex): Promise<{ tier: number; tx: string }> {
  const res = await publicDecrypt(instance, [tierHandle]);
  const tx = await api.revealTier(player, res.abiEncodedClearValues, res.decryptionProof);
  return { tier: Number(res.values[0]), tx };
}
