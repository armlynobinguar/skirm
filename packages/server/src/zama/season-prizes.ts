// Season prizes in cSKIRM (Zama FHEVM on Sepolia): the operator side of packages/fhevm
// SeasonPrizes.sol. Anyone funds a season's pool with encrypted cSKIRM from the web; when the worker
// locks a season it posts the final top N here and the contract pays each place its fixed split by
// confidential transfer. The server never sees an amount: it sends the standings (addresses, best
// first) and nothing else, and reads back only the public season record (paid or not).
//
// Gated by ZAMA_ENABLED. Env: ZAMA_OPERATOR_PRIVATE_KEY (the deploy's PRIZES_OPERATOR; without it
// nothing is paid), SEPOLIA_RPC_URL, ZAMA_PRIZES_ADDRESS (default: the SeasonPrizes address in
// packages/fhevm/deployments/sepolia.json, via @skirm/fhevm/generated; null until it is deployed,
// and then the whole feature is a no-op). The key is never logged.
import { SeasonPrizesAbi, sepolia } from '@skirm/fhevm/generated';
import { retryRead } from '@skirm/shared';
import { Contract, JsonRpcProvider, Wallet, ZeroAddress } from 'ethers';
import { OperatorQueue, operatorQueue } from './operator-queue';
import { zamaServerConfig, type ZamaServerConfig } from './sealed-match';
import { OPERATOR_KEY_RE } from './settlement';

/** SeasonPrizes.getSeason, as the server uses it. */
export interface ChainPrizeSeason {
  paid: boolean;
  contributions: number;
  winners: number;
}

/** The SeasonPrizes calls the worker makes as the operator (an interface, so tests fake it). */
export interface SeasonPrizesOperator {
  readonly address: string;
  /** How many places the contract pays (its split's length): the most standings worth posting. */
  places(): Promise<number>;
  season(season: number): Promise<ChainPrizeSeason>;
  /**
   * Sends payout and waits for it; returns the tx hash. `winners` is best first, null for a place
   * whose player has no linked wallet (its share is carried to the next season).
   */
  payout(season: number, winners: (string | null)[]): Promise<string>;
}

type Tx = { hash: string; wait(): Promise<unknown> };

/** The contract calls the operator needs (an ethers Contract bound to the operator wallet, or a fake). */
export interface PrizesContract {
  getSeason(season: bigint): Promise<{ paid: boolean; contributions: bigint; winners: bigint }>;
  splits(): Promise<readonly bigint[]>;
  payout(season: bigint, winners: string[]): Promise<Tx>;
}

/** SeasonPrizes as the operator, one transaction at a time through the operator queue. */
export class ContractSeasonPrizesOperator implements SeasonPrizesOperator {
  readonly address: string;

  constructor(
    address: string,
    private readonly contract: PrizesContract,
    /** Shared with the operator account's other senders in this process, so none race for a nonce. */
    private readonly queue = new OperatorQueue(),
  ) {
    this.address = address.toLowerCase();
  }

  async places(): Promise<number> {
    return (await retryRead(() => this.contract.splits())).length;
  }

  async season(season: number): Promise<ChainPrizeSeason> {
    const s = await retryRead(() => this.contract.getSeason(BigInt(season)));
    return { paid: s.paid, contributions: Number(s.contributions), winners: Number(s.winners) };
  }

  payout(season: number, winners: (string | null)[]): Promise<string> {
    const list = winners.map((w) => w ?? ZeroAddress);
    return this.queue.run(async () => {
      const tx = await this.contract.payout(BigInt(season), list);
      await tx.wait();
      return tx.hash;
    });
  }
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** ZAMA_PRIZES_ADDRESS, else the deployments file; null when not deployed. */
export function prizesAddress(env: Record<string, string | undefined> = process.env): string | null {
  const override = env.ZAMA_PRIZES_ADDRESS?.trim();
  return override && ADDRESS_RE.test(override) ? override : (sepolia.contracts.SeasonPrizes ?? null);
}

interface OperatorLog {
  warn(msg: string): void;
}

/**
 * The season prizes operator when ZAMA_ENABLED is on, SeasonPrizes is deployed (or
 * ZAMA_PRIZES_ADDRESS set) and ZAMA_OPERATOR_PRIVATE_KEY holds a key; else null and season close
 * pays nothing on chain (a missing or malformed key logs a warning, never the key).
 */
export function createSeasonPrizesOperator(
  env: Record<string, string | undefined> = process.env,
  log: OperatorLog = console,
  cfg: ZamaServerConfig = zamaServerConfig(env),
): ContractSeasonPrizesOperator | null {
  const address = prizesAddress(env);
  if (!cfg.enabled || !address) return null;
  const key = env.ZAMA_OPERATOR_PRIVATE_KEY?.trim();
  if (!key || !OPERATOR_KEY_RE.test(key)) {
    log.warn(
      key
        ? 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not a 32-byte hex key, season prizes are not paid on chain'
        : 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not set, season prizes are not paid on chain',
    );
    return null;
  }
  const wallet = new Wallet(key.startsWith('0x') ? key : `0x${key}`, new JsonRpcProvider(cfg.rpcUrl, sepolia.chainId, { staticNetwork: true }));
  const c = new Contract(address, SeasonPrizesAbi, wallet);
  const fn = (name: string) => c.getFunction(name);
  const contract: PrizesContract = {
    getSeason: (s) => fn('getSeason')(s) as ReturnType<PrizesContract['getSeason']>,
    splits: () => fn('splits')() as Promise<readonly bigint[]>,
    payout: (s, winners) => fn('payout')(s, winners) as Promise<Tx>,
  };
  return new ContractSeasonPrizesOperator(address, contract, operatorQueue(wallet.address));
}
