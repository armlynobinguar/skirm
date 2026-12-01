// "Get started on Sepolia": the checklist's pure part. Every confidential action needs an EVM
// wallet on Sepolia with a little ETH for gas, then some cSKIRM; each step's state comes from the
// chain (and the account's linked address), never from a "done" flag the page remembers.
import { isZeroHandle, type Handle } from '@/lib/zama/fhe';

/** The public faucet offered next to (or instead of) skirm's own drip. */
export const PUBLIC_FAUCET_URL = 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia';

/**
 * Enough Sepolia ETH to count as "has gas": 0.0001 ETH pays for dozens of confidential
 * transactions at Sepolia's usual fees (a fraction of a gwei per gas).
 */
export const MIN_GAS_WEI = 100_000_000_000_000n;

/** How often the open checklist re-reads the chain (a drip or a faucet claim lands in seconds). */
export const ONBOARDING_POLL_MS = 10_000;

export type StepId = 'wallet' | 'link' | 'eth' | 'cskirm';
/** done: the chain says so. ready: the next thing to do. waiting: an earlier step comes first. */
export type StepState = 'done' | 'ready' | 'waiting';

export interface ChecklistInput {
  /** The connected wallet's address (null: not connected). */
  walletAddress: string | null;
  onSepolia: boolean;
  signedIn: boolean;
  /** The account's linked EVM address (lower-case), null when none; undefined while loading. */
  linkedAddress: string | null | undefined;
  /** The wallet's Sepolia ETH, in wei (null: not read yet). */
  ethWei: bigint | null;
  /** The wallet's cSKIRM balance handle (null: not read yet; all zeros: never held any). */
  cskirmHandle: Handle | null;
}

export interface Checklist {
  steps: Record<StepId, StepState>;
  /** The first step not done yet, or null when every step is done. */
  current: StepId | null;
  allDone: boolean;
}

export const STEP_ORDER: readonly StepId[] = ['wallet', 'link', 'eth', 'cskirm'];

/**
 * Each step's state. Linking needs a signed-in account; test ETH and cSKIRM don't (the public faucet
 * and the token's own faucet work without one), so a signed-out visitor can still get going.
 */
export function checklist(input: ChecklistInput): Checklist {
  const wallet = input.walletAddress !== null && input.onSepolia;
  const linked =
    wallet && input.signedIn && !!input.linkedAddress && input.linkedAddress.toLowerCase() === input.walletAddress!.toLowerCase();
  const eth = wallet && input.ethWei !== null && input.ethWei >= MIN_GAS_WEI;
  const cskirm = wallet && input.cskirmHandle !== null && !isZeroHandle(input.cskirmHandle);
  const steps: Record<StepId, StepState> = {
    wallet: wallet ? 'done' : 'ready',
    link: linked ? 'done' : wallet ? 'ready' : 'waiting',
    eth: eth ? 'done' : wallet ? 'ready' : 'waiting',
    cskirm: cskirm ? 'done' : wallet && eth ? 'ready' : 'waiting',
  };
  const current = STEP_ORDER.find((id) => steps[id] !== 'done') ?? null;
  return { steps, current, allDone: current === null };
}

/** The address's Sepolia ETH in wei. */
export async function readEthBalance(provider: { getBalance(address: string): Promise<bigint> }, address: string): Promise<bigint> {
  return provider.getBalance(address);
}

/** "0.0005" ETH from wei: up to 6 decimals, trailing zeros dropped. */
export function formatEth(wei: bigint): string {
  const whole = wei / 10n ** 18n;
  const frac = (wei % 10n ** 18n).toString().padStart(18, '0').slice(0, 6).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** "in 3h 20m" style wait until an ISO time, or null once it passed. */
export function waitUntil(iso: string, nowMs: number): string | null {
  const left = Math.ceil((Date.parse(iso) - nowMs) / 1000);
  if (!Number.isFinite(left) || left <= 0) return null;
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return m > 0 ? `${m}m` : `${left}s`;
}
