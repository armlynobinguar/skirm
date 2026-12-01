// cSKIRM (ConfidentialSkirmCredits, ERC-7984) calls used by the credits widget.
import { ConfidentialSkirmCreditsAbi } from '@skirm/fhevm/generated';
import { receiptBlock } from '@skirm/shared';
import { Contract, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import type { Handle } from '@/lib/zama/fhe';
import { ZamaWalletError } from '@/lib/zama/wallet';
import { trackTx } from '@/lib/zama/steps';

/** The deployed cSKIRM address, or a `not_deployed` error. */
export function creditsAddress(): HexAddress {
  const address = zamaConfig.contracts.credits;
  if (!address) {
    throw new ZamaWalletError(
      'not_deployed',
      'cSKIRM is not deployed yet: deploy packages/fhevm to Sepolia or set NEXT_PUBLIC_ZAMA_CREDITS_ADDRESS.',
    );
  }
  return address;
}

function credits(runner: ContractRunner): Contract {
  return new Contract(creditsAddress(), ConfidentialSkirmCreditsAbi, runner);
}

/** `{ blockTag }` overrides for a view call pinned to a block (none: the latest). */
const at = (blockTag?: number) => (blockTag ? [{ blockTag }] : []);

/** The holder's encrypted balance handle (all zeros if they never held cSKIRM), at `blockTag` if given. */
export async function readBalanceHandle(runner: ContractRunner, holder: string, blockTag?: number): Promise<Handle> {
  return (await credits(runner).getFunction('confidentialBalanceOf')(holder, ...at(blockTag))) as Handle;
}

export interface FaucetStatus {
  /** Base units (6 decimals) per claim; 0 means the faucet is off. */
  amount: bigint;
  /** Unix seconds from which `holder` can claim (0: now). */
  availableAt: number;
}

export async function readFaucet(runner: ContractRunner, holder: string, blockTag?: number): Promise<FaucetStatus> {
  const c = credits(runner);
  const [amount, availableAt] = await Promise.all([
    c.getFunction('faucetAmount')(...at(blockTag)) as Promise<bigint>,
    c.getFunction('nextFaucetClaimAt')(holder, ...at(blockTag)) as Promise<bigint>,
  ]);
  return { amount, availableAt: Number(availableAt) };
}

/** Sends claimFaucet() and waits for one confirmation; returns the tx hash and the block it landed in. */
export async function claimFaucet(signer: ContractRunner): Promise<{ hash: string; block: number | undefined }> {
  const { tx, receipt } = await trackTx(() => credits(signer).getFunction('claimFaucet')() as Promise<{ hash: string; wait: () => Promise<unknown> }>);
  return { hash: tx.hash, block: receiptBlock(receipt) };
}

/** "3h 20m" / "12m" / "45s" until `availableAt`, or null if it is already claimable. */
export function formatWait(availableAt: number, nowSec: number): string | null {
  const left = Math.ceil(availableAt - nowSec);
  if (left <= 0) return null;
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return `${m}m`;
  return `${left}s`;
}

/** 0x1234…abcd */
export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}
