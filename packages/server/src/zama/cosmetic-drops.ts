// Earned cosmetic drops (Zama FHEVM on Sepolia): the server side of packages/fhevm CosmeticDrops.sol.
// Two jobs:
//   grant  (realtime, operator key) → on every 5th ranked win of a player with a linked EVM address,
//                                     grant a drop. The contract draws its rarity under FHE; the
//                                     server never learns it (it is not on the ciphertext's ACL).
//   fulfil (api, no key)            → once the player opened the drop on chain (`Claimed`, after the
//                                     KMS proof), grant them a catalog item of that rarity, recorded
//                                     in cosmetics_owned with source `drop:<dropId>` (so it is
//                                     granted once). The rarity is read from the chain, never from
//                                     the request.
// Drops are earned, never sold: nothing here charges credits.
//
// Gated by ZAMA_ENABLED. Env: SEPOLIA_RPC_URL, ZAMA_DROPS_ADDRESS (default: the CosmeticDrops address
// in packages/fhevm/deployments/sepolia.json, via @skirm/fhevm/generated; null until it is deployed),
// ZAMA_OPERATOR_PRIVATE_KEY (granting only). The key is never logged.
import { CosmeticDropsAbi, sepolia } from '@skirm/fhevm/generated';
import { dropIdPreimage, dropSource, dropStatus, pickDropItem, retryRead, type DropStatus } from '@skirm/shared';
import { Contract, JsonRpcProvider, Wallet, id as keccakUtf8 } from 'ethers';
import { OperatorQueue, operatorQueue } from './operator-queue';
import { zamaServerConfig, type ZamaServerConfig } from './sealed-match';
import { OPERATOR_KEY_RE } from './settlement';

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const DROP_ID_RE = /^0x[0-9a-fA-F]{64}$/;

/** A drop's on-chain id: keccak256 of dropIdPreimage(accountId, rankedWins). */
export function dropIdFor(accountId: string, rankedWins: number): string {
  return keccakUtf8(dropIdPreimage(accountId, rankedWins));
}

export function isDropId(v: string): boolean {
  return DROP_ID_RE.test(v) && !/^0x0{64}$/.test(v);
}

/** CosmeticDrops.getDrop, as the server uses it (address lower-case). */
export interface ChainDrop {
  player: string;
  /** Unix seconds. */
  grantedAt: number;
  status: DropStatus;
  /** The verified roll and rarity once `claimed`, else 0. */
  roll: number;
  rarity: number;
}

export function parseChainDrop(d: { player: string; grantedAt: bigint; status: bigint; roll: bigint; rarity: bigint }): ChainDrop {
  return {
    player: String(d.player).toLowerCase(),
    grantedAt: Number(d.grantedAt),
    status: dropStatus(d.status),
    roll: Number(d.roll),
    rarity: Number(d.rarity),
  };
}

/** Reads CosmeticDrops (mocked in tests). */
export interface DropsReader {
  /** The contract address (lower-case). */
  readonly address: string;
  getDrop(dropId: string): Promise<ChainDrop>;
}

/** CosmeticDrops over JSON-RPC (ethers), read-only. */
export class EthersDropsReader implements DropsReader {
  readonly address: string;
  private readonly contract: Contract;

  constructor(address: string, rpcUrl: string) {
    this.address = address.toLowerCase();
    this.contract = new Contract(address, CosmeticDropsAbi, new JsonRpcProvider(rpcUrl, sepolia.chainId, { staticNetwork: true }));
  }

  async getDrop(dropId: string): Promise<ChainDrop> {
    return parseChainDrop(await retryRead(() => this.contract.getFunction('getDrop')(dropId)));
  }
}

/** ZAMA_DROPS_ADDRESS, else the deployments file; null when not deployed. */
export function dropsAddress(env: Record<string, string | undefined> = process.env): string | null {
  const override = env.ZAMA_DROPS_ADDRESS?.trim();
  return override && ADDRESS_RE.test(override) ? override : sepolia.contracts.CosmeticDrops;
}

/** The reader when ZAMA_ENABLED is on and CosmeticDrops is deployed, else null. */
export function createDropsReader(env: Record<string, string | undefined> = process.env): DropsReader | null {
  const cfg = zamaServerConfig(env);
  const address = dropsAddress(env);
  if (!cfg.enabled || !address) return null;
  return new EthersDropsReader(address, cfg.rpcUrl);
}

// ---------- granting (operator) ----------

/** What realtime needs to grant drops (an interface, so tests fake it). */
export interface DropGranter {
  /** Whether a drop with this id was granted already (a retried grant must not send twice). */
  exists(dropId: string): Promise<boolean>;
  /** Sends grant and waits for it; returns the tx hash. */
  grant(dropId: string, player: string): Promise<string>;
}

type Tx = { hash: string; wait(): Promise<unknown> };

/** The contract calls the granter makes (an ethers Contract bound to the operator wallet, or a fake). */
export interface DropsContract {
  getDrop(dropId: string): Promise<{ player: string; grantedAt: bigint; status: bigint; roll: bigint; rarity: bigint }>;
  grant(dropId: string, player: string): Promise<Tx>;
}

/** CosmeticDrops as the operator. */
export class ContractDropGranter implements DropGranter {
  constructor(
    private readonly contract: DropsContract,
    /** One operator transaction at a time (shared with the operator's other senders), so none race for a nonce. */
    private readonly queue = new OperatorQueue(),
  ) {}

  async exists(dropId: string): Promise<boolean> {
    const d = parseChainDrop(await retryRead(() => this.contract.getDrop(dropId)));
    return d.status !== 'none';
  }

  grant(dropId: string, player: string): Promise<string> {
    return this.queue.run(async () => {
      const tx = await this.contract.grant(dropId, player);
      await tx.wait();
      return tx.hash;
    });
  }
}

interface OperatorLog {
  warn(msg: string): void;
}

/**
 * The granter when ZAMA_ENABLED is on, CosmeticDrops is deployed and ZAMA_OPERATOR_PRIVATE_KEY holds a
 * key; else null and no drop is granted (a missing or malformed key logs a warning, never the key).
 */
export function createDropGranter(
  env: Record<string, string | undefined> = process.env,
  log: OperatorLog = console,
  cfg: ZamaServerConfig = zamaServerConfig(env),
): ContractDropGranter | null {
  const address = dropsAddress(env);
  if (!cfg.enabled || !address) return null;
  const key = env.ZAMA_OPERATOR_PRIVATE_KEY?.trim();
  if (!key || !OPERATOR_KEY_RE.test(key)) {
    log.warn(
      key
        ? 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not a 32-byte hex key, cosmetic drops are not granted'
        : 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not set, cosmetic drops are not granted',
    );
    return null;
  }
  const wallet = new Wallet(key.startsWith('0x') ? key : `0x${key}`, new JsonRpcProvider(cfg.rpcUrl, sepolia.chainId, { staticNetwork: true }));
  const c = new Contract(address, CosmeticDropsAbi, wallet);
  const contract: DropsContract = {
    getDrop: (id) => c.getFunction('getDrop')(id) as ReturnType<DropsContract['getDrop']>,
    grant: (id, player) => c.getFunction('grant')(id, player) as Promise<Tx>,
  };
  return new ContractDropGranter(contract, operatorQueue(wallet.address));
}

// ---------- fulfilment (api) ----------

/** The cosmetics repo calls fulfilment needs (CosmeticsRepo fits). */
export interface DropCosmetics {
  ownedRows(accountId: string): Promise<readonly { itemId: string; source: string }[]>;
  grant(accountId: string, itemId: string, source: string): Promise<void>;
}

export type DropFulfilment =
  | {
      ok: true;
      roll: number;
      rarity: number;
      /** The item granted for this drop (null: the player already owns every item it could give). */
      itemId: string | null;
      /** True when it had been granted before (nothing new written). */
      already: boolean;
    }
  | { ok: false; error: 'unknown_drop' | 'not_your_drop' | 'not_claimed'; message: string };

/**
 * Grants the item for a claimed drop to `accountId`, whose linked address must be the drop's player.
 * Idempotent: a drop already fulfilled answers with the item it gave. The pick is fixed by the drop
 * id and what the player owns (pickDropItem), so two concurrent calls pick the same item.
 */
export async function fulfilDrop(
  reader: DropsReader,
  cosmetics: DropCosmetics,
  input: { accountId: string; evmAddress: string; dropId: string },
): Promise<DropFulfilment> {
  const drop = await reader.getDrop(input.dropId);
  if (drop.status === 'none') return { ok: false, error: 'unknown_drop', message: 'no drop with this id' };
  if (drop.player !== input.evmAddress.toLowerCase())
    return { ok: false, error: 'not_your_drop', message: 'this drop belongs to another address' };
  if (drop.status !== 'claimed')
    return { ok: false, error: 'not_claimed', message: 'open the drop on chain first (claim, then finalize with the proof)' };
  const source = dropSource(input.dropId);
  const rows = await cosmetics.ownedRows(input.accountId);
  const prior = rows.find((r) => r.source === source);
  if (prior) return { ok: true, roll: drop.roll, rarity: drop.rarity, itemId: prior.itemId, already: true };
  const itemId = pickDropItem(drop.rarity, rows.map((r) => r.itemId), input.dropId.toLowerCase());
  if (itemId) await cosmetics.grant(input.accountId, itemId, source);
  return { ok: true, roll: drop.roll, rarity: drop.rarity, itemId, already: false };
}

/** The items each fulfilled drop gave, by drop id (from cosmetics_owned sources). */
export function fulfilledDrops(rows: readonly { itemId: string; source: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) if (r.source.startsWith('drop:')) out[r.source.slice(5)] = r.itemId;
  return out;
}
