// Agent rentals in cSKIRM with sealed prices (Zama FHEVM on Sepolia): the server side of
// packages/fhevm AgentRentals.sol. The price, the payment and the refund all stay on chain as
// ciphertexts; the server only reads public records. It checks an offer an owner registers against
// the `OfferPosted` event of its transaction, and turns a `Rented` event for the caller's linked EVM
// address into a one-match pass (the same `rentals` row a NEAR or credit rental gets).
//
// Gated by ZAMA_ENABLED. Env: SEPOLIA_RPC_URL, ZAMA_RENTALS_ADDRESS (default: the AgentRentals
// address in packages/fhevm/deployments/sepolia.json, via @skirm/fhevm/generated; null until it is
// deployed). The server holds no key here and sends no transaction.
import { AgentRentalsAbi, sepolia } from '@skirm/fhevm/generated';
import { agentRefPreimage, rentalPassStatus, type RentalPassStatus } from '@skirm/shared';
import { Contract, Interface, JsonRpcProvider, id as keccakUtf8 } from 'ethers';
import { zamaServerConfig } from './sealed-match';

/** An offer's `agentRef`: keccak256 of agentRefPreimage(agentId) (the web computes the same). */
export function rentalAgentRef(agentId: string): string {
  return keccakUtf8(agentRefPreimage(agentId));
}

/** AgentRentals.getOffer, as the server uses it (addresses lower-case). */
export interface ChainRentalOffer {
  /** address(0) when there is no such offer. */
  owner: string;
  agentRef: string;
  active: boolean;
  rentals: number;
}

/** AgentRentals.getPass. */
export interface ChainRentalPass {
  offerId: bigint;
  renter: string;
  status: RentalPassStatus;
}

/** The AgentRentals events one transaction emitted (only this contract's logs). */
export interface RentalTxEvents {
  /** missing: no receipt (unknown or not mined yet); failed: reverted. */
  status: 'ok' | 'missing' | 'failed';
  offersPosted: { offerId: bigint; owner: string; agentRef: string }[];
  rented: { passId: bigint; offerId: bigint; renter: string }[];
}

/** Reads AgentRentals (mocked in tests). */
export interface RentalsReader {
  /** The contract address (lower-case). */
  readonly address: string;
  getOffer(offerId: bigint): Promise<ChainRentalOffer>;
  getPass(passId: bigint): Promise<ChainRentalPass>;
  txEvents(txHash: string): Promise<RentalTxEvents>;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const iface = new Interface(AgentRentalsAbi);

/** Picks this contract's OfferPosted and Rented events out of receipt logs (exported for tests). */
export function parseRentalLogs(address: string, logs: readonly { address: string; topics: readonly string[]; data: string }[]): Omit<RentalTxEvents, 'status'> {
  const out: Omit<RentalTxEvents, 'status'> = { offersPosted: [], rented: [] };
  for (const log of logs) {
    if (log.address.toLowerCase() !== address.toLowerCase()) continue;
    let parsed;
    try {
      parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
    } catch {
      continue;
    }
    if (parsed?.name === 'OfferPosted')
      out.offersPosted.push({ offerId: BigInt(parsed.args[0]), owner: String(parsed.args[1]).toLowerCase(), agentRef: String(parsed.args[2]).toLowerCase() });
    else if (parsed?.name === 'Rented')
      out.rented.push({ passId: BigInt(parsed.args[0]), offerId: BigInt(parsed.args[1]), renter: String(parsed.args[2]).toLowerCase() });
  }
  return out;
}

/** AgentRentals over JSON-RPC (ethers). */
export class EthersRentalsReader implements RentalsReader {
  readonly address: string;
  private readonly provider: JsonRpcProvider;
  private readonly contract: Contract;

  constructor(address: string, rpcUrl: string) {
    this.address = address.toLowerCase();
    this.provider = new JsonRpcProvider(rpcUrl, sepolia.chainId, { staticNetwork: true });
    this.contract = new Contract(address, AgentRentalsAbi, this.provider);
  }

  async getOffer(offerId: bigint): Promise<ChainRentalOffer> {
    const o = await this.contract.getFunction('getOffer')(offerId);
    return { owner: String(o.owner).toLowerCase(), agentRef: String(o.agentRef).toLowerCase(), active: !!o.active, rentals: Number(o.rentals) };
  }

  async getPass(passId: bigint): Promise<ChainRentalPass> {
    const p = await this.contract.getFunction('getPass')(passId);
    return { offerId: BigInt(p.offerId), renter: String(p.renter).toLowerCase(), status: rentalPassStatus(p.status) };
  }

  async txEvents(txHash: string): Promise<RentalTxEvents> {
    const receipt = await this.provider.getTransactionReceipt(txHash);
    if (!receipt) return { status: 'missing', offersPosted: [], rented: [] };
    if (receipt.status !== 1) return { status: 'failed', offersPosted: [], rented: [] };
    return { status: 'ok', ...parseRentalLogs(this.address, receipt.logs) };
  }
}

/** ZAMA_RENTALS_ADDRESS, else the deployments file; null when not deployed. */
export function rentalsAddress(env: Record<string, string | undefined> = process.env): string | null {
  const override = env.ZAMA_RENTALS_ADDRESS?.trim();
  if (override && ADDRESS_RE.test(override)) return override;
  return sepolia.contracts.AgentRentals;
}

/** The reader when ZAMA_ENABLED is on and AgentRentals is deployed, else null. */
export function createRentalsReader(env: Record<string, string | undefined> = process.env): RentalsReader | null {
  const cfg = zamaServerConfig(env);
  const address = rentalsAddress(env);
  if (!cfg.enabled || !address) return null;
  return new EthersRentalsReader(address, cfg.rpcUrl);
}

export class RentalCheckError extends Error {
  constructor(
    readonly code: 'tx_pending' | 'tx_failed' | 'no_offer' | 'wrong_owner' | 'offer_inactive' | 'no_rental' | 'wrong_renter',
    message: string,
  ) {
    super(message);
    this.name = 'RentalCheckError';
  }
}

/**
 * Checks the transaction an owner says posted its offer: it emitted `OfferPosted` for this agent,
 * from the owner's linked address, and the offer is still active on chain. Returns its offer id.
 */
export async function checkPostedOffer(
  reader: RentalsReader,
  input: { txHash: string; ownerAddress: string; agentId: string },
): Promise<bigint> {
  const ev = await reader.txEvents(input.txHash);
  if (ev.status === 'missing') throw new RentalCheckError('tx_pending', 'the transaction is not on chain yet, try again in a moment');
  if (ev.status === 'failed') throw new RentalCheckError('tx_failed', 'the transaction failed on chain');
  const ref = rentalAgentRef(input.agentId).toLowerCase();
  const posted = ev.offersPosted.find((o) => o.agentRef === ref);
  if (!posted) throw new RentalCheckError('no_offer', 'the transaction posted no offer for this agent');
  const owner = input.ownerAddress.toLowerCase();
  if (posted.owner !== owner) throw new RentalCheckError('wrong_owner', 'the offer was posted by another address');
  const now = await reader.getOffer(posted.offerId);
  if (!now.active || now.owner !== owner) throw new RentalCheckError('offer_inactive', 'the offer is no longer active on chain');
  return posted.offerId;
}

/**
 * The passes a `confirm` transaction granted to `renterAddress`: its `Rented` events for that
 * address, each checked against `getPass` (granted, same renter and offer).
 */
export async function checkRentedPasses(
  reader: RentalsReader,
  input: { txHash: string; renterAddress: string },
): Promise<{ passId: bigint; offerId: bigint }[]> {
  const ev = await reader.txEvents(input.txHash);
  if (ev.status === 'missing') throw new RentalCheckError('tx_pending', 'the transaction is not on chain yet, try again in a moment');
  if (ev.status === 'failed') throw new RentalCheckError('tx_failed', 'the transaction failed on chain');
  const me = input.renterAddress.toLowerCase();
  const mine = ev.rented.filter((r) => r.renter === me);
  if (!mine.length) {
    if (ev.rented.length) throw new RentalCheckError('wrong_renter', 'the rental in this transaction is for another address');
    throw new RentalCheckError('no_rental', 'the transaction granted no rental');
  }
  const out: { passId: bigint; offerId: bigint }[] = [];
  for (const r of mine) {
    const p = await reader.getPass(r.passId);
    if (p.status !== 'granted' || p.renter !== me || p.offerId !== r.offerId) throw new RentalCheckError('no_rental', 'the chain does not show this rental as granted');
    out.push({ passId: r.passId, offerId: r.offerId });
  }
  return out;
}

/** The `rentals.tx_hash` a sealed pass is recorded under: one pass per chain pass, across retries. */
export function rentalPassKey(contractAddress: string, passId: bigint | string): string {
  return `zama-rental:${contractAddress.toLowerCase()}:${passId.toString()}`;
}
