// Agent rentals paid in cSKIRM with sealed prices (Zama FHEVM, packages/fhevm AgentRentals.sol), in
// plain TypeScript: the agent reference the contract stores, its pass statuses, and the payment
// rule the contract runs on ciphertexts, run here on plaintexts (tests, the UI's explanation). It
// has no runtime imports (packages/fhevm's Hardhat tests load it as CommonJS); the keccak256 of
// `agentRefPreimage` is taken by the caller (ethers `id()` on the server and the web).

/** AgentRentals.PassStatus, by index. */
export const RENTAL_PASS_STATUSES = ['none', 'pending', 'granted', 'refused'] as const;
export type RentalPassStatus = (typeof RENTAL_PASS_STATUSES)[number];

/** Highest treasury fee the contract accepts (basis points of the price). */
export const RENTAL_MAX_FEE_BPS = 1000;

/** The contract status name for a numeric status (unknown values read as 'none'). */
export function rentalPassStatus(n: number | bigint): RentalPassStatus {
  return RENTAL_PASS_STATUSES[Number(n)] ?? 'none';
}

/**
 * The string whose keccak256 (UTF-8) is an offer's `agentRef`: it ties the on-chain offer to one
 * off-chain agent without putting the agent's name or skills on chain.
 */
export function agentRefPreimage(agentId: string): string {
  if (!agentId) throw new Error('agentId is required');
  return `skirm-agent:${agentId}`;
}

/** What one rental moves, as AgentRentals computes it under FHE. */
export interface RentalSettlement {
  /** amount >= price: the pass is granted. */
  ok: boolean;
  /** To the agent's owner: price - fee, or 0. */
  owner: bigint;
  /** To the treasury: the fee, or 0. */
  fee: bigint;
  /** Back to the renter: the change, or everything when short. */
  refund: bigint;
}

/**
 * The rule AgentRentals applies to a payment: covered (`paid >= price`), the owner gets the price
 * minus the fee (floor of `price * bps / 10_000`, 0 without a treasury) and the renter the change;
 * short, the renter gets everything back and nobody is paid.
 */
export function rentalSettlement(price: bigint, paid: bigint, feeBps: number, hasTreasury = true): RentalSettlement {
  const fee = hasTreasury ? (price * BigInt(feeBps)) / 10_000n : 0n;
  if (paid < price) return { ok: false, owner: 0n, fee: 0n, refund: paid };
  return { ok: true, owner: price - fee, fee, refund: paid - price };
}
