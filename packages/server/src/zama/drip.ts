// "Get started on Sepolia": a small Sepolia ETH drip to a player's linked EVM address, so a first
// visit (a judge, a new player) can pay gas for the confidential features without hunting for a
// faucet. The api sends it (POST /zama/drip); the limits live in @skirm/db (ZamaDripsRepo).
//
// Gated by ZAMA_ENABLED and a key. Env: ZAMA_DRIP_KEY (a dedicated funded key; falls back to
// ZAMA_OPERATOR_PRIVATE_KEY, which then also pays for drips), ZAMA_DRIP_WEI (per drip, default
// 0.0005 ETH), ZAMA_DRIP_DAILY_CAP (drips per 24 hours, default 50), SEPOLIA_RPC_URL. The key is
// never logged.
//
// Fees: Sepolia's base fee is a few wei to a few gwei, and ethers' default 1 gwei priority fee would
// cost more than the base fee many times over, draining the drip wallet fast. A plain transfer needs
// no priority to land on Sepolia, so the tip is 0.002 gwei and the fee cap is twice the latest base
// fee plus that tip (room for the base fee to rise for a few blocks).
import { sepolia } from '@skirm/fhevm/generated';
import { JsonRpcProvider, Wallet } from 'ethers';
import { operatorQueue, type OperatorQueue } from './operator-queue';
import { OPERATOR_KEY_RE } from './settlement';
import { zamaServerConfig } from './sealed-match';

/** 0.0005 ETH. */
export const DEFAULT_DRIP_WEI = 500_000_000_000_000n;
export const DEFAULT_DRIP_DAILY_CAP = 50;
/** 0.002 gwei: the priority fee every drip pays. */
export const DRIP_TIP_WEI = 2_000_000n;
/** Gas of a plain ETH transfer to an EOA (a linked address signed a message, so it has a key). */
export const TRANSFER_GAS = 21_000n;

export interface DripFees {
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
}

/** The EIP-1559 fees of a drip from the latest base fee: tip 0.002 gwei, cap base × 2 + tip. */
export function dripFees(baseFeePerGas: bigint, tip: bigint = DRIP_TIP_WEI): DripFees {
  return { maxPriorityFeePerGas: tip, maxFeePerGas: baseFeePerGas * 2n + tip };
}

/** Sends drips (mocked in tests). */
export interface DripSender {
  /** The drip wallet's address (fund this one). */
  readonly address: string;
  /** An address's Sepolia ETH balance, in wei. */
  balanceOf(address: string): Promise<bigint>;
  /** Broadcasts `wei` to `to` with the low fees above; resolves once broadcast (not mined). */
  send(to: string, wei: bigint): Promise<{ txHash: string }>;
}

export interface DripConfig {
  amountWei: bigint;
  dailyCap: number;
}

/** What the api needs for the drip: the sender and the limits. */
export interface DripDeps extends DripConfig {
  sender: DripSender;
}

interface DripLog {
  warn(msg: string): void;
}

/** ZAMA_DRIP_WEI and ZAMA_DRIP_DAILY_CAP, each falling back to its default when unset or invalid. */
export function dripConfig(env: Record<string, string | undefined> = process.env, log: DripLog = console): DripConfig {
  let amountWei = DEFAULT_DRIP_WEI;
  const rawWei = env.ZAMA_DRIP_WEI?.trim();
  if (rawWei) {
    if (/^[1-9][0-9]{0,30}$/.test(rawWei)) amountWei = BigInt(rawWei);
    else log.warn(`zama: ZAMA_DRIP_WEI=${JSON.stringify(rawWei)} is not a positive integer of wei; using ${DEFAULT_DRIP_WEI}`);
  }
  let dailyCap = DEFAULT_DRIP_DAILY_CAP;
  const rawCap = env.ZAMA_DRIP_DAILY_CAP?.trim();
  if (rawCap) {
    const n = Number(rawCap);
    if (Number.isSafeInteger(n) && n > 0) dailyCap = n;
    else log.warn(`zama: ZAMA_DRIP_DAILY_CAP=${JSON.stringify(rawCap)} is not a positive integer; using ${DEFAULT_DRIP_DAILY_CAP}`);
  }
  return { amountWei, dailyCap };
}

/** The narrow wallet surface the sender uses (an ethers Wallet on a provider, or a fake). */
export interface DripWallet {
  readonly address: string;
  getBalance(address: string): Promise<bigint>;
  /** The latest block's base fee (null before London, never on Sepolia). */
  latestBaseFee(): Promise<bigint | null>;
  sendTransaction(tx: { to: string; value: bigint; gasLimit: bigint; type: 2 } & DripFees): Promise<{ hash: string }>;
}

/** Sends from one wallet, one broadcast at a time (shared queue with any other sender of the key). */
export class WalletDripSender implements DripSender {
  readonly address: string;

  constructor(
    private readonly wallet: DripWallet,
    private readonly queue: OperatorQueue = operatorQueue(wallet.address),
  ) {
    this.address = wallet.address.toLowerCase();
  }

  balanceOf(address: string): Promise<bigint> {
    return this.wallet.getBalance(address);
  }

  send(to: string, wei: bigint): Promise<{ txHash: string }> {
    return this.queue.run(async () => {
      const base = await this.wallet.latestBaseFee();
      if (base === null) throw new Error('the latest block has no base fee');
      const tx = await this.wallet.sendTransaction({ to, value: wei, gasLimit: TRANSFER_GAS, type: 2, ...dripFees(base) });
      return { txHash: tx.hash };
    });
  }
}

/**
 * The drip when ZAMA_ENABLED is on and ZAMA_DRIP_KEY (else ZAMA_OPERATOR_PRIVATE_KEY) holds a
 * 32-byte hex key; else null (a malformed key logs a warning, never the key itself).
 */
export function createDrip(env: Record<string, string | undefined> = process.env, log: DripLog = console): DripDeps | null {
  const cfg = zamaServerConfig(env);
  if (!cfg.enabled) return null;
  const own = env.ZAMA_DRIP_KEY?.trim();
  const name = own ? 'ZAMA_DRIP_KEY' : 'ZAMA_OPERATOR_PRIVATE_KEY';
  const key = own || env.ZAMA_OPERATOR_PRIVATE_KEY?.trim();
  if (!key) return null;
  if (!OPERATOR_KEY_RE.test(key)) {
    log.warn(`zama: ${name} is not a 32-byte hex key, the test ETH drip is off`);
    return null;
  }
  if (!own) log.warn('zama: ZAMA_DRIP_KEY is not set, the test ETH drip pays from the operator key');
  const provider = new JsonRpcProvider(cfg.rpcUrl, sepolia.chainId, { staticNetwork: true });
  const wallet = new Wallet(key.startsWith('0x') ? key : `0x${key}`, provider);
  const sender = new WalletDripSender({
    address: wallet.address,
    getBalance: (a) => provider.getBalance(a),
    latestBaseFee: async () => (await provider.getBlock('latest'))?.baseFeePerGas ?? null,
    sendTransaction: (tx) => wallet.sendTransaction(tx),
  });
  return { sender, ...dripConfig(env, log) };
}
