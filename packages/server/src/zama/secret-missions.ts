// Secret missions (Zama FHEVM on Sepolia): the game server's side of packages/fhevm
// SecretMissions.sol. Each UTC day the worker opens the day's mission (a public type; its target N
// is drawn on chain, so the operator never learns it) and reveals the previous day's N and
// completion count with the KMS proof. After each stored ranked match realtime encrypts each linked
// player's metric (@skirm/shared secretMissionMetric) with the relayer SDK, bound to the contract and
// the operator, and submits it; the contract checks it against N under FHE. The api reads the public
// record to show the mission and to check a reward claim after the reveal.
//
// Gated by ZAMA_ENABLED. Env: ZAMA_OPERATOR_PRIVATE_KEY (the operator key the other Zama features
// use; without it nothing is sent, reading still works), SEPOLIA_RPC_URL, ZAMA_MISSIONS_ADDRESS
// (default: the SecretMissions address in packages/fhevm/deployments/sepolia.json, via
// @skirm/fhevm/generated; not deployed yet), ZAMA_RELAYER_URL (default: the SDK's Sepolia relayer).
// The key is never logged.
import { SecretMissionsAbi, sepolia } from '@skirm/fhevm/generated';
import { retryRead, waitForHandles, withFreshKmsProof } from '@skirm/shared';
import { Contract, JsonRpcProvider, Wallet } from 'ethers';
import { nodeRelayer, type RelayerInstance } from './benchmark-seeds';
import { OperatorQueue, operatorQueue } from './operator-queue';
import { sealedMatchKey, zamaServerConfig, type ZamaServerConfig } from './sealed-match';
import { OPERATOR_KEY_RE } from './settlement';

/** SecretMissions.missionOf, as the server uses it. */
export interface ChainMission {
  day: number;
  set: boolean;
  /** The contract's kind id (@skirm/shared SECRET_MISSIONS). */
  kind: number;
  revealRequested: boolean;
  revealed: boolean;
  /** N, once revealed (null before). */
  target: number | null;
  /** Players who completed it, once revealed (null before). */
  completions: number | null;
  submissions: number;
}

/** The public reads (api, web-facing views). */
export interface SecretMissionReader {
  /** The contract address (lower-case). */
  readonly address: string;
  mission(day: number): Promise<ChainMission>;
}

/** The calls the operator makes (an interface, so tests fake it). */
export interface SecretMissionOperator extends SecretMissionReader {
  /** Sends setMission(kind) for today and waits for it; returns the tx hash. */
  setMission(kind: number): Promise<string>;
  submitted(day: number, matchId: string, player: string): Promise<boolean>;
  /** Encrypts `metric` as the operator and sends submit; returns the tx hash. */
  submit(day: number, matchId: string, player: string, metric: number): Promise<string>;
  /** Opens the day (if not yet), public-decrypts N and the count and sends finalizeReveal with the KMS proof. */
  reveal(day: number): Promise<{ target: number; completions: number }>;
}

type Tx = { hash: string; wait(): Promise<unknown> };

type RawMission = { kind: bigint; set: boolean; revealRequested: boolean; revealed: boolean; target: bigint; completions: bigint; submissions: bigint };

/** The contract calls (an ethers Contract bound to the operator wallet or a provider, or a fake). */
export interface MissionsContract {
  missionOf(day: number): Promise<RawMission>;
  revealHandles(day: number): Promise<readonly string[]>;
  submitted(day: number, key: string, player: string): Promise<boolean>;
  setMission(kind: number): Promise<Tx>;
  submit(day: number, key: string, player: string, handle: string, proof: string): Promise<Tx>;
  requestReveal(day: number): Promise<Tx>;
  finalizeReveal(day: number, clear: string, proof: string): Promise<Tx>;
}

/** The relayer SDK's encrypted input builder (the node build's createEncryptedInput). */
export interface EncryptedInputBuilder {
  add16(value: number | bigint): EncryptedInputBuilder;
  encrypt(): Promise<{ handles: (Uint8Array | string)[]; inputProof: Uint8Array | string }>;
}

export type MissionRelayer = Pick<RelayerInstance, 'publicDecrypt'> & {
  createEncryptedInput(contractAddress: string, userAddress: string): EncryptedInputBuilder;
};

/** missionOf's tuple as ChainMission (exported for tests). */
export function parseChainMission(day: number, m: RawMission): ChainMission {
  return {
    day,
    set: !!m.set,
    kind: Number(m.kind),
    revealRequested: !!m.revealRequested,
    revealed: !!m.revealed,
    target: m.revealed ? Number(m.target) : null,
    completions: m.revealed ? Number(m.completions) : null,
    submissions: Number(m.submissions),
  };
}

/** Lower-case 0x hex of SDK bytes. */
export function hexOf(v: Uint8Array | string): string {
  if (typeof v === 'string') return (v.startsWith('0x') ? v : `0x${v}`).toLowerCase();
  let out = '0x';
  for (const b of v) out += b.toString(16).padStart(2, '0');
  return out;
}

/** The SDK keys results by handle hex; match case-insensitively. */
function clearOf(values: Record<string, bigint | boolean | string>, handle: string): number {
  const lower = handle.toLowerCase();
  for (const [k, v] of Object.entries(values)) if (k.toLowerCase() === lower) return Number(typeof v === 'boolean' ? (v ? 1 : 0) : BigInt(v));
  throw new Error('the relayer returned no value for the handle');
}

const U16_MAX = 65_535;

/** SecretMissions as the operator (or read-only, with no relayer or signer needed). */
export class ContractSecretMissions implements SecretMissionOperator {
  readonly address: string;

  constructor(
    address: string,
    private readonly contract: MissionsContract,
    /** The operator address the encrypted inputs are bound to (the account that sends submit). */
    private readonly operatorAddress: string,
    private readonly relayer: () => Promise<MissionRelayer>,
    /** One operator transaction at a time (shared with the operator's other senders), so none race for a nonce. */
    private readonly queue = new OperatorQueue(),
  ) {
    this.address = address.toLowerCase();
  }

  async mission(day: number): Promise<ChainMission> {
    return parseChainMission(day, await retryRead(() => this.contract.missionOf(day)));
  }

  setMission(kind: number): Promise<string> {
    return this.send(() => this.contract.setMission(kind));
  }

  submitted(day: number, matchId: string, player: string): Promise<boolean> {
    return retryRead(() => this.contract.submitted(day, sealedMatchKey(matchId), player));
  }

  async submit(day: number, matchId: string, player: string, metric: number): Promise<string> {
    if (!Number.isInteger(metric) || metric < 0 || metric > U16_MAX) throw new RangeError(`metric ${metric} is not a uint16`);
    const sdk = await this.relayer();
    const enc = await sdk.createEncryptedInput(this.address, this.operatorAddress).add16(metric).encrypt();
    const handle = hexOf(enc.handles[0]!);
    return this.send(() => this.contract.submit(day, sealedMatchKey(matchId), player, handle, hexOf(enc.inputProof)));
  }

  async reveal(day: number): Promise<{ target: number; completions: number }> {
    const m = await this.mission(day);
    if (m.revealed) return { target: m.target!, completions: m.completions! };
    if (!m.revealRequested) await this.send(() => this.contract.requestReveal(day));
    const handles = [...(await waitForHandles(() => this.contract.revealHandles(day)))];
    // A rejected KMS proof (KMSInvalidSigner) is fetched again and resent.
    const res = await withFreshKmsProof(
      async () => (await this.relayer()).publicDecrypt(handles),
      async (res) => {
        await this.send(() => this.contract.finalizeReveal(day, res.abiEncodedClearValues, res.decryptionProof));
        return res;
      },
    );
    return { target: clearOf(res.clearValues, handles[0]!), completions: clearOf(res.clearValues, handles[1]!) };
  }

  private send(fn: () => Promise<Tx>): Promise<string> {
    return this.queue.run(async () => {
      const tx = await fn();
      await tx.wait();
      return tx.hash;
    });
  }
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** ZAMA_MISSIONS_ADDRESS, else the deployments file; null when not deployed. */
export function secretMissionsAddress(env: Record<string, string | undefined> = process.env): string | null {
  const override = env.ZAMA_MISSIONS_ADDRESS?.trim();
  return override && ADDRESS_RE.test(override) ? override : sepolia.contracts.SecretMissions;
}

function bind(c: Contract): MissionsContract {
  const fn = (name: string) => c.getFunction(name);
  return {
    missionOf: (day) => fn('missionOf')(day) as Promise<RawMission>,
    revealHandles: (day) => fn('revealHandles')(day) as Promise<readonly string[]>,
    submitted: (day, key, player) => fn('submitted')(day, key, player) as Promise<boolean>,
    setMission: (kind) => fn('setMission')(kind) as Promise<Tx>,
    submit: (day, key, player, handle, proof) => fn('submit')(day, key, player, handle, proof) as Promise<Tx>,
    requestReveal: (day) => fn('requestReveal')(day) as Promise<Tx>,
    finalizeReveal: (day, clear, proof) => fn('finalizeReveal')(day, clear, proof) as Promise<Tx>,
  };
}

/** The public reader when ZAMA_ENABLED is on and SecretMissions is deployed (no key needed); else null. */
export function createSecretMissionReader(
  env: Record<string, string | undefined> = process.env,
  cfg: ZamaServerConfig = zamaServerConfig(env),
): SecretMissionReader | null {
  const address = secretMissionsAddress(env);
  if (!cfg.enabled || !address) return null;
  const provider = new JsonRpcProvider(cfg.rpcUrl, sepolia.chainId, { staticNetwork: true });
  const noRelayer = () => Promise.reject(new Error('read-only: no relayer'));
  return new ContractSecretMissions(address, bind(new Contract(address, SecretMissionsAbi, provider)), '0x0000000000000000000000000000000000000000', noRelayer);
}

interface OperatorLog {
  warn(msg: string): void;
}

/**
 * The operator when ZAMA_ENABLED is on, SecretMissions is deployed and ZAMA_OPERATOR_PRIVATE_KEY holds a
 * key; else null and nothing is sent (a missing or malformed key logs a warning, never the key).
 */
export function createSecretMissionOperator(
  env: Record<string, string | undefined> = process.env,
  log: OperatorLog = console,
  cfg: ZamaServerConfig = zamaServerConfig(env),
): ContractSecretMissions | null {
  const address = secretMissionsAddress(env);
  if (!cfg.enabled || !address) return null;
  const key = env.ZAMA_OPERATOR_PRIVATE_KEY?.trim();
  if (!key || !OPERATOR_KEY_RE.test(key)) {
    log.warn(
      key
        ? 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not a 32-byte hex key, secret missions are not submitted'
        : 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not set, secret missions are not submitted',
    );
    return null;
  }
  const wallet = new Wallet(key.startsWith('0x') ? key : `0x${key}`, new JsonRpcProvider(cfg.rpcUrl, sepolia.chainId, { staticNetwork: true }));
  const relayer = nodeRelayer(cfg.rpcUrl, env.ZAMA_RELAYER_URL?.trim() || undefined) as unknown as () => Promise<MissionRelayer>;
  return new ContractSecretMissions(address, bind(new Contract(address, SecretMissionsAbi, wallet)), wallet.address, relayer, operatorQueue(wallet.address));
}
