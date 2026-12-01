// Confidential skill royalties (Zama FHEVM on Sepolia): the game server's operator side of
// packages/fhevm SkillRoyalties.sol. After a ranked win the realtime server sends one `accrue` per
// match, listing (writer address, skillRef, tier) for each equipped skill of the winning crew whose
// writer linked an EVM address. The contract draws each encrypted amount from the cSKIRM pool; the
// server never sees an amount, and the writer claims from its own wallet.
//
// Gated by ZAMA_ENABLED. Env: ZAMA_OPERATOR_PRIVATE_KEY (the operator key the other Zama features
// use; without it nothing is accrued), SEPOLIA_RPC_URL, ZAMA_ROYALTIES_ADDRESS (default: the
// SkillRoyalties address in packages/fhevm/deployments/sepolia.json, via @skirm/fhevm/generated;
// not deployed yet, so null and off until it is). The key is never logged.
import { SkillRoyaltiesAbi, sepolia } from '@skirm/fhevm/generated';
import { retryRead, skillRefPreimage } from '@skirm/shared';
import { Contract, JsonRpcProvider, Wallet, id } from 'ethers';
import { OperatorQueue, operatorQueue } from './operator-queue';
import { sealedMatchKey, zamaServerConfig, type ZamaServerConfig } from './sealed-match';
import { OPERATOR_KEY_RE } from './settlement';

/** One accrual as the server sends it. */
export interface RoyaltyAccrual {
  /** The writer's linked EVM address. */
  writer: string;
  skillId: string;
  version: number;
  /** The contract tier (royaltyTierIndex): 0 ranked, 1 sealed ranked. */
  tier: number;
}

/** The SkillRoyalties calls the realtime server makes as the operator (an interface, so tests fake it). */
export interface RoyaltyOperator {
  /** Whether the match's royalties are already recorded. */
  accrued(matchId: string): Promise<boolean>;
  /** Sends one accrue for the match and waits for it; returns the tx hash. */
  accrue(matchId: string, items: readonly RoyaltyAccrual[]): Promise<string>;
}

type Tx = { hash: string; wait(): Promise<unknown> };

/** The contract calls the operator needs (an ethers Contract bound to the operator wallet, or a fake). */
export interface RoyaltyContract {
  matchAccrued(key: string): Promise<boolean>;
  accrue(key: string, items: { writer: string; skillRef: string; tier: number }[]): Promise<Tx>;
}

/** keccak256("skirm-skill:<skillId>:<version>"): the skill reference SkillAuction and SkillRoyalties share. */
export const skillRefOf = (skillId: string, version: number): string => id(skillRefPreimage(skillId, version));

/** SkillRoyalties as the operator. */
export class ContractRoyaltyOperator implements RoyaltyOperator {
  constructor(
    private readonly contract: RoyaltyContract,
    /** One operator transaction at a time (shared with the operator's other senders), so none race for a nonce. */
    private readonly queue = new OperatorQueue(),
  ) {}

  accrued(matchId: string): Promise<boolean> {
    return retryRead(() => this.contract.matchAccrued(sealedMatchKey(matchId)));
  }

  accrue(matchId: string, items: readonly RoyaltyAccrual[]): Promise<string> {
    const batch = items.map((i) => ({ writer: i.writer, skillRef: skillRefOf(i.skillId, i.version), tier: i.tier }));
    return this.queue.run(async () => {
      const tx = await this.contract.accrue(sealedMatchKey(matchId), batch);
      await tx.wait();
      return tx.hash;
    });
  }
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** ZAMA_ROYALTIES_ADDRESS, else the deployments file; null when not deployed. */
export function royaltiesAddress(env: Record<string, string | undefined> = process.env): string | null {
  const override = env.ZAMA_ROYALTIES_ADDRESS?.trim();
  return override && ADDRESS_RE.test(override) ? override : (sepolia.contracts.SkillRoyalties ?? null);
}

interface OperatorLog {
  warn(msg: string): void;
}

/**
 * The royalty operator when ZAMA_ENABLED is on, SkillRoyalties is deployed and
 * ZAMA_OPERATOR_PRIVATE_KEY holds a key; else null and nothing accrues (a missing or malformed key
 * logs a warning, never the key).
 */
export function createRoyaltyOperator(
  env: Record<string, string | undefined> = process.env,
  log: OperatorLog = console,
  cfg: ZamaServerConfig = zamaServerConfig(env),
): ContractRoyaltyOperator | null {
  const address = royaltiesAddress(env);
  if (!cfg.enabled || !address) return null;
  const key = env.ZAMA_OPERATOR_PRIVATE_KEY?.trim();
  if (!key || !OPERATOR_KEY_RE.test(key)) {
    log.warn(
      key
        ? 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not a 32-byte hex key, skill royalties are not accrued'
        : 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not set, skill royalties are not accrued',
    );
    return null;
  }
  const wallet = new Wallet(key.startsWith('0x') ? key : `0x${key}`, new JsonRpcProvider(cfg.rpcUrl, sepolia.chainId, { staticNetwork: true }));
  const c = new Contract(address, SkillRoyaltiesAbi, wallet);
  return new ContractRoyaltyOperator(
    {
      matchAccrued: (k) => c.getFunction('matchAccrued')(k) as Promise<boolean>,
      accrue: (k, items) => c.getFunction('accrue')(k, items) as Promise<Tx>,
    },
    operatorQueue(wallet.address),
  );
}
