// Sealed community votes (Zama FHEVM on Sepolia): the operator's side of packages/fhevm
// SealedPolls.sol. Each ISO week the worker opens "Skill of the week" with the Exchange's top skills
// as options; players vote from their own wallets with an encrypted option index (the server never
// sees a ballot, and nobody sees the running tallies). When the week ends the worker closes the poll
// (the tallies become publicly decryptable), public-decrypts the totals through the Zama relayer and
// submits them with the KMS proof. Close and finalize are open to anyone, so the web can do both too.
//
// Gated by ZAMA_ENABLED. Env: ZAMA_OPERATOR_PRIVATE_KEY (the operator account; without it no poll
// opens), SEPOLIA_RPC_URL, ZAMA_POLLS_ADDRESS (default: the SealedPolls address in
// packages/fhevm/deployments/sepolia.json, via @skirm/fhevm/generated), ZAMA_RELAYER_URL (default:
// the SDK's Sepolia relayer). The key is never logged.
import { SealedPollsAbi, sepolia } from '@skirm/fhevm/generated';
import {
  POLL_MAX_OPTIONS,
  POLL_MAX_TITLE_BYTES,
  POLL_MIN_OPTIONS,
  SKILL_OF_THE_WEEK,
  clampLabel,
  isoWeek,
  isoWeekEndSec,
  pollIdPreimage,
  pollStatus,
  previousIsoWeek,
  retryRead,
  withFreshKmsProof,
  type PollStatus,
} from '@skirm/shared';
import { Contract, JsonRpcProvider, Wallet, id as keccakUtf8 } from 'ethers';
import { nodeRelayer, type RelayerInstance } from './benchmark-seeds';
import { OperatorQueue, operatorQueue } from './operator-queue';
import { OPERATOR_KEY_RE } from './settlement';
import { zamaServerConfig, type ZamaServerConfig } from './sealed-match';

/** SealedPolls.getPoll, as the server uses it. */
export interface ChainPoll {
  status: PollStatus;
  /** Unix seconds. */
  endTime: number;
  voters: number;
  title: string;
  labels: string[];
  /** One total per option once finalized, else empty. */
  results: number[];
}

/** The SealedPolls calls the worker makes as the operator (an interface, so tests fake it). */
export interface PollOperator {
  /** The contract address (lower-case). */
  readonly address: string;
  read(pollId: string): Promise<ChainPoll>;
  /** Sends createPoll (open to anyone) and waits for it; returns the tx hash. */
  create(pollId: string, title: string, labels: readonly string[], endTime: number): Promise<string>;
  /** Sends close and waits for it; returns the tx hash. */
  close(pollId: string): Promise<string>;
  /** Public-decrypts the tallies and sends finalize with the KMS proof. */
  finalize(pollId: string): Promise<{ txHash: string; results: number[] }>;
}

/** The on-chain id of a poll: keccak256 of "skirm-poll:<kind>:<period>" (the web computes the same). */
export const sealedPollId = (kind: string, period: string): string => keccakUtf8(pollIdPreimage(kind, period));

/** getPoll's tuple as ChainPoll (exported for tests). */
export function parseChainPoll(p: { endTime: bigint; status: bigint; voters: bigint; title: string; labels: readonly string[]; results: readonly bigint[] }): ChainPoll {
  return {
    status: pollStatus(p.status),
    endTime: Number(p.endTime),
    voters: Number(p.voters),
    title: String(p.title),
    labels: [...p.labels].map(String),
    results: [...p.results].map(Number),
  };
}

type Tx = { hash: string; wait(): Promise<unknown> };

/** The contract calls the operator needs (an ethers Contract bound to the operator wallet, or a fake). */
export interface PollsContract {
  getPoll(pollId: string): Promise<{ endTime: bigint; status: bigint; voters: bigint; title: string; labels: readonly string[]; results: readonly bigint[] }>;
  tallyHandles(pollId: string): Promise<readonly string[]>;
  createPoll(pollId: string, title: string, labels: string[], endTime: number, allowlistOnly: boolean): Promise<Tx>;
  close(pollId: string): Promise<Tx>;
  finalize(pollId: string, clear: string, proof: string): Promise<Tx>;
}

/** The SDK keys results by handle hex; match case-insensitively. */
function clearOf(values: Record<string, bigint | boolean | string>, handle: string): number {
  const lower = handle.toLowerCase();
  for (const [k, v] of Object.entries(values)) if (k.toLowerCase() === lower) return Number(v as bigint);
  throw new Error('the relayer returned no value for a tally handle');
}

/** SealedPolls as the operator: ethers for transactions (one at a time per key), the relayer for the totals. */
export class ContractPollOperator implements PollOperator {
  readonly address: string;

  constructor(
    address: string,
    private readonly contract: PollsContract,
    private readonly relayer: () => Promise<Pick<RelayerInstance, 'publicDecrypt'>>,
    private readonly queue = new OperatorQueue(),
  ) {
    this.address = address.toLowerCase();
  }

  async read(pollId: string): Promise<ChainPoll> {
    return parseChainPoll(await retryRead(() => this.contract.getPoll(pollId)));
  }

  create(pollId: string, title: string, labels: readonly string[], endTime: number): Promise<string> {
    return this.send(() => this.contract.createPoll(pollId, title, [...labels], endTime, false));
  }

  close(pollId: string): Promise<string> {
    return this.send(() => this.contract.close(pollId));
  }

  async finalize(pollId: string): Promise<{ txHash: string; results: number[] }> {
    const handles = [...(await retryRead(() => this.contract.tallyHandles(pollId)))].map(String);
    // A rejected KMS proof (KMSInvalidSigner) is fetched again and resent.
    const { res, txHash } = await withFreshKmsProof(
      async () => (await this.relayer()).publicDecrypt(handles),
      async (res) => ({ res, txHash: await this.send(() => this.contract.finalize(pollId, res.abiEncodedClearValues, res.decryptionProof)) }),
    );
    return { txHash, results: handles.map((h) => clearOf(res.clearValues, h)) };
  }

  private send(fn: () => Promise<Tx>): Promise<string> {
    return this.queue.run(async () => {
      const tx = await fn();
      await tx.wait();
      return tx.hash;
    });
  }
}

/** A poll opened within this long of the week's end would barely run: the worker waits for next week. */
export const POLL_MIN_WINDOW_SEC = 3_600;

interface PassLog {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
}

/** What one weekly pass did (tx hashes), for logs and tests. */
export interface PollPassResult {
  week: string;
  created?: string;
  closed?: string;
  finalized?: { txHash: string; results: number[] };
}

/**
 * One pass of the weekly "Skill of the week" job: finishes last week's poll (close once it has
 * ended, finalize once it is closing; one step per pass so each read sees the last transaction),
 * then opens this week's if it does not exist yet, with `options()` as the labels (trimmed to the
 * contract's limits; fewer than two options and nothing opens). Idempotent: the poll id is derived
 * from the ISO week, so overlapping passes or several workers can't open a second one (a duplicate
 * createPoll reverts PollExists).
 */
export async function weeklyPollPass(o: {
  operator: PollOperator;
  options: () => Promise<readonly string[]>;
  now: () => number;
  log: PassLog;
}): Promise<PollPassResult> {
  const { kind, title } = SKILL_OF_THE_WEEK;
  const now = o.now();
  const nowSec = Math.floor(now / 1000);
  const out: PollPassResult = { week: isoWeek(now) };

  const lastId = sealedPollId(kind, previousIsoWeek(now));
  const last = await o.operator.read(lastId);
  if (last.status === 'open' && nowSec >= last.endTime) {
    out.closed = await o.operator.close(lastId);
    o.log.info('poll closed', { week: previousIsoWeek(now), voters: last.voters });
  } else if (last.status === 'closing') {
    out.finalized = await o.operator.finalize(lastId);
    o.log.info('poll finalized', { week: previousIsoWeek(now), results: out.finalized.results });
  }

  const thisId = sealedPollId(kind, out.week);
  const current = await o.operator.read(thisId);
  const endTime = isoWeekEndSec(now);
  if (current.status === 'none' && endTime - nowSec >= POLL_MIN_WINDOW_SEC) {
    const labels = [...new Set((await o.options()).map((l) => clampLabel(l)).filter(Boolean))].slice(0, POLL_MAX_OPTIONS);
    if (labels.length < POLL_MIN_OPTIONS) {
      o.log.warn('poll not opened: fewer than two options', { week: out.week, options: labels.length });
    } else {
      out.created = await o.operator.create(thisId, clampLabel(title, POLL_MAX_TITLE_BYTES), labels, endTime);
      o.log.info('poll opened', { week: out.week, options: labels.length, endTime });
    }
  }
  return out;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** ZAMA_POLLS_ADDRESS, else the deployments file; null when not deployed. */
export function pollsAddress(env: Record<string, string | undefined> = process.env): string | null {
  const override = env.ZAMA_POLLS_ADDRESS?.trim();
  return override && ADDRESS_RE.test(override) ? override : sepolia.contracts.SealedPolls;
}

interface OperatorLog {
  warn(msg: string): void;
}

/**
 * The operator when ZAMA_ENABLED is on, SealedPolls is deployed and ZAMA_OPERATOR_PRIVATE_KEY holds a
 * key; else null and no poll opens (a missing or malformed key logs a warning, never the key). Sends
 * share the account's operator queue, so they never race another sender of the same key for a nonce.
 */
export function createPollOperator(
  env: Record<string, string | undefined> = process.env,
  log: OperatorLog = console,
  cfg: ZamaServerConfig = zamaServerConfig(env),
): PollOperator | null {
  const address = pollsAddress(env);
  if (!cfg.enabled || !address) return null;
  const key = env.ZAMA_OPERATOR_PRIVATE_KEY?.trim();
  if (!key || !OPERATOR_KEY_RE.test(key)) {
    log.warn(
      key
        ? 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not a 32-byte hex key, no sealed polls open'
        : 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not set, no sealed polls open',
    );
    return null;
  }
  const wallet = new Wallet(key.startsWith('0x') ? key : `0x${key}`, new JsonRpcProvider(cfg.rpcUrl, sepolia.chainId, { staticNetwork: true }));
  const c = new Contract(address, SealedPollsAbi, wallet);
  const fn = (name: string) => c.getFunction(name);
  const contract: PollsContract = {
    getPoll: (id) => fn('getPoll')(id) as ReturnType<PollsContract['getPoll']>,
    tallyHandles: (id) => fn('tallyHandles')(id) as Promise<string[]>,
    createPoll: (id, title, labels, end, allowlistOnly) => fn('createPoll')(id, title, labels, end, allowlistOnly) as Promise<Tx>,
    close: (id) => fn('close')(id) as Promise<Tx>,
    finalize: (id, clear, proof) => fn('finalize')(id, clear, proof) as Promise<Tx>,
  };
  return new ContractPollOperator(address, contract, nodeRelayer(cfg.rpcUrl, env.ZAMA_RELAYER_URL?.trim() || undefined), operatorQueue(wallet.address));
}
