// Agent rentals in cSKIRM with sealed prices on AgentRentals (packages/fhevm, Sepolia), behind
// NEXT_PUBLIC_ZAMA_ENABLED: the contract calls and the flows RentOut and RentShelf use when NEAR is off.
//
// Owner: link the wallet's EVM address, encrypt the price in this tab, postOffer, then register the
// offer with the api (it checks the OfferPosted event). Ending it: withdrawOffer, then the api.
// Renter: make AgentRentals a cSKIRM operator once, encrypt the amount, rent. The contract compares
// it with the sealed price under FHE, pays the owner and refunds the change (everything when short).
// Then the one public bit ("it covered the price") is decrypted and confirmed with its KMS proof, and
// the confirm transaction goes to the api, which records the one-match pass.
import { AgentRentalsAbi } from '@skirm/fhevm/generated';
import { agentRefPreimage, waitForHandles, withFreshKmsProof, type WaitOptions } from '@skirm/shared';
import { Contract, id as keccakUtf8, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import { publicDecrypt, type EncryptedInput, type Hex } from '@/lib/zama/fhe';
import { trackTx } from '@/lib/zama/steps';
import { ZamaWalletError } from '@/lib/zama/wallet';

/** The AgentRentals address, or null while it is not deployed (rentals then stay hidden). */
export function sealedRentalsAddress(): HexAddress | null {
  return zamaConfig.contracts.rentals ?? null;
}

/** The AgentRentals address, or a not_deployed error. */
export function requireRentalsAddress(): HexAddress {
  const address = sealedRentalsAddress();
  if (!address) throw new ZamaWalletError('not_deployed', 'AgentRentals is not deployed yet: deploy packages/fhevm to Sepolia or set NEXT_PUBLIC_ZAMA_RENTALS_ADDRESS.');
  return address;
}

/** The agent's on-chain reference (the api computes the same). */
export function rentalAgentRef(agentId: string): Hex {
  return keccakUtf8(agentRefPreimage(agentId)) as Hex;
}

type Tx = { hash: string; wait: () => Promise<{ logs?: readonly unknown[] } | null> };

/** The AgentRentals calls the rental screens need (an interface, so tests fake the chain). */
export interface RentalsApi {
  /** Posts the offer; resolves with its id (OfferPosted) and the transaction hash the api checks. */
  postOffer(agentRef: Hex, price: EncryptedInput): Promise<{ offerId: bigint; txHash: string }>;
  withdrawOffer(offerId: bigint): Promise<string>;
  /** Pays for the offer; resolves with the pass id (RentRequested). */
  rent(offerId: bigint, amount: EncryptedInput): Promise<bigint>;
  okHandle(passId: bigint): Promise<Hex>;
  confirm(passId: bigint, abiEncodedClearValue: Hex, decryptionProof: Hex): Promise<string>;
}

/** AgentRentals through ethers, signed by `runner` (a JsonRpcSigner). */
export function rentalsApi(runner: ContractRunner, address: string = requireRentalsAddress()): RentalsApi {
  const c = new Contract(address, AgentRentalsAbi, runner);
  /** The first `event` this contract logged in the receipt, or null. */
  const find = (logs: readonly unknown[] | undefined, event: string) => {
    for (const log of logs ?? []) {
      try {
        const parsed = c.interface.parseLog(log as { topics: string[]; data: string });
        if (parsed?.name === event) return parsed;
      } catch {
        // Another contract's log (the token's transfers): skip it.
      }
    }
    return null;
  };
  return {
    async postOffer(agentRef, price) {
      const { tx, receipt } = await trackTx(() => c.getFunction('postOffer')(agentRef, price.handle, price.inputProof) as Promise<Tx>);
      const ev = find(receipt?.logs, 'OfferPosted');
      if (!ev) throw new Error('The offer was posted but its id was not found in the receipt.');
      return { offerId: BigInt(ev.args[0] as bigint), txHash: tx.hash };
    },
    async withdrawOffer(offerId) {
      const { tx } = await trackTx(() => c.getFunction('withdrawOffer')(offerId) as Promise<Tx>);
      return tx.hash;
    },
    async rent(offerId, amount) {
      const { receipt } = await trackTx(() => c.getFunction('rent')(offerId, amount.handle, amount.inputProof) as Promise<Tx>);
      const ev = find(receipt?.logs, 'RentRequested');
      if (!ev) throw new Error('The rental was paid but its pass id was not found in the receipt.');
      return BigInt(ev.args[0] as bigint);
    },
    okHandle: async (passId) => (await c.getFunction('okHandle')(passId)) as Hex,
    async confirm(passId, values, proof) {
      const { tx } = await trackTx(() => c.getFunction('confirm')(passId, values, proof) as Promise<Tx>);
      return tx.hash;
    },
  };
}

/** What a paid rental came to. */
export interface RentOutcome {
  passId: bigint;
  /** The payment covered the price: the pass is granted (false: everything was refunded). */
  ok: boolean;
  /** The confirm transaction: the api turns its `Rented` event into the pass. */
  confirmTx: string;
}

/**
 * Pays for a rental, then opens its one public bit and confirms it with the KMS proof (a rejected
 * proof is fetched again and resent). The amount is already encrypted for AgentRentals.
 */
export async function rentAndConfirm(
  api: RentalsApi,
  instance: Parameters<typeof publicDecrypt>[0],
  offerId: bigint,
  amount: EncryptedInput,
  wait: WaitOptions = {},
): Promise<RentOutcome> {
  const passId = await api.rent(offerId, amount);
  // A lagging RPC can still hand back a zero handle right after the rent transaction.
  const [handle] = await waitForHandles(async () => [await api.okHandle(passId)], wait);
  let ok = false;
  const confirmTx = await withFreshKmsProof(
    () => publicDecrypt(instance, [handle!]),
    (res) => {
      ok = res.values[0] === true || res.values[0] === 1n;
      return api.confirm(passId, res.abiEncodedClearValues, res.decryptionProof);
    },
  );
  return { passId, ok, confirmTx };
}

/** Whether the cSKIRM rental mode is on: Zama enabled and AgentRentals known. */
export function sealedRentalsOn(): boolean {
  return zamaConfig.enabled && sealedRentalsAddress() !== null;
}
