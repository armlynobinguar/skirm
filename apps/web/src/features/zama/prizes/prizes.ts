// Season prizes on SeasonPrizes (packages/fhevm, Sepolia), behind NEXT_PUBLIC_ZAMA_ENABLED: the
// contract calls and the encrypt / decrypt steps the Leaderboards' "Prize pool 🔒 cSKIRM" card is
// built from.
//
// Anyone adds to a season's pool: make SeasonPrizes a cSKIRM operator once, encrypt the amount in this
// tab, fund. The pool total is never opened (the split is public, so an open pool would give every
// prize away). At season end the worker posts the top N and the contract pays each place by
// confidential transfer; a winner user-decrypts its own prize here.
import { SeasonPrizesAbi } from '@skirm/fhevm/generated';
import { DEFAULTS } from '@skirm/shared';
import { Contract, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import { isZeroHandle, userDecryptUint, type EncryptedInput, type Hex, type TypedDataSigner } from '@/lib/zama/fhe';
import { trackTx } from '@/lib/zama/steps';
import { ZamaWalletError } from '@/lib/zama/wallet';

/** The SeasonPrizes address, or a not_deployed error. */
export function prizesAddress(): HexAddress {
  const address = zamaConfig.contracts.prizes;
  if (!address) {
    throw new ZamaWalletError('not_deployed', 'SeasonPrizes is not deployed yet: deploy packages/fhevm to Sepolia or set NEXT_PUBLIC_ZAMA_PRIZES_ADDRESS.');
  }
  return address;
}

/** SeasonPrizes.getSeason, as the web reads it. */
export interface ChainPrizeSeason {
  paid: boolean;
  /** How many contributions the pool took (the count is public, the amounts are not). */
  contributions: number;
  /** Places paid at payout. */
  winners: number;
}

type Tx = { hash: string; wait: () => Promise<unknown> };

/** The SeasonPrizes calls the page needs (an interface, so tests fake the chain). */
export interface PrizesApi {
  season(season: number): Promise<ChainPrizeSeason>;
  /** The caller's prize handle for `season` (zero handle when it was not paid one). */
  prizeOf(season: number, who: string): Promise<Hex>;
  /** The caller's running contribution handle for `season` (zero handle before it added any). */
  contributionOf(season: number, who: string): Promise<Hex>;
  fund(season: number, enc: EncryptedInput): Promise<string>;
}

/** SeasonPrizes through ethers: reads on `runner`, writes signed by it (a JsonRpcSigner). */
export function prizesApi(runner: ContractRunner, address: string = prizesAddress()): PrizesApi {
  const c = new Contract(address, SeasonPrizesAbi, runner);
  return {
    async season(season) {
      const s = (await c.getFunction('getSeason')(BigInt(season))) as { paid: boolean; contributions: bigint; winners: bigint };
      return { paid: !!s.paid, contributions: Number(s.contributions), winners: Number(s.winners) };
    },
    prizeOf: async (season, who) => (await c.getFunction('prizeOf')(BigInt(season), who)) as Hex,
    contributionOf: async (season, who) => (await c.getFunction('contributionOf')(BigInt(season), who)) as Hex,
    async fund(season, enc) {
      const { tx } = await trackTx(() => c.getFunction('fund')(BigInt(season), enc.handle, enc.inputProof) as Promise<Tx>);
      return tx.hash;
    },
  };
}

/** "30 / 20 / 15 / 5 ×7 %": the public split, as the card states it. */
export function splitLabel(splits: readonly number[] = DEFAULTS.season.splitBps): string {
  const pct = splits.map((b) => b / 100);
  const head: string[] = [];
  let i = 0;
  while (i < pct.length) {
    let j = i;
    while (j + 1 < pct.length && pct[j + 1] === pct[i]) j++;
    const n = j - i + 1;
    head.push(n > 2 ? `${pct[i]} ×${n}` : Array(n).fill(String(pct[i])).join(' / '));
    i = j + 1;
  }
  return `${head.join(' / ')} %`;
}

/** User-decrypts one of the caller's handles (a prize or a contribution); null for a zero handle. */
export async function revealHandle(
  instance: Parameters<typeof userDecryptUint>[0],
  signer: TypedDataSigner,
  contract: string,
  handle: Hex,
): Promise<bigint | null> {
  if (isZeroHandle(handle)) return null;
  return userDecryptUint(instance, signer, { handle, contractAddress: contract });
}
