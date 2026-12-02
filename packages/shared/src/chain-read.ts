// Reading Sepolia through a public, load-balanced RPC.
//
// The 10-wallet Sepolia simulations found two ways a plain read goes wrong:
// - It times out (or the node answers 429/5xx). One unretried timeout stopped a whole auction flow.
// - It is stale. Right after a transaction lands, another node behind the same RPC URL can still
//   answer from an older block: a market just closed still reads Open, an auction's reveal handles
//   still read as zero. The relayer refuses to decrypt a zero handle, so the reveal fails.
// - A gas estimate is stale the same way: right after SkillAuction.close was mined, a finalize
//   estimate on another node still saw Open and reverted with WrongStatus(1).
// retryRead retries the first kind. For the second: readAtBlock and waitForChain read at the
// receipt's block (blockTag) so a node that has not seen it yet answers "unknown block" instead of
// old state, and poll with backoff; retryStale re-runs an estimate or call that reverted with one of
// the contracts' "not in that state yet" errors (STALE_REVERTS).

/** Attempts in all for one read (the first try and three retries). */
export const READ_TRIES = 4;
/** Wait between read retries. */
export const READ_RETRY_MS = 1_500;
/**
 * Polls before giving up on stale state. The wait doubles from CHAIN_POLL_MS up to
 * CHAIN_POLL_MAX_MS: 1 + 2 + 4 × 10 s, about 45 s, three or four Sepolia blocks.
 */
export const CHAIN_POLLS = 13;
export const CHAIN_POLL_MS = 1_000;
export const CHAIN_POLL_MAX_MS = 4_000;
/** Attempts in all for an estimate or call that reverted on stale state (waits 1.5, 3, 6 s). */
export const STALE_TRIES = 4;
export const STALE_RETRY_MS = 1_500;
export const STALE_RETRY_MAX_MS = 6_000;

const TRANSIENT_CODES = new Set(['TIMEOUT', 'NETWORK_ERROR', 'SERVER_ERROR', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
const TRANSIENT_TEXT = /time(d)? ?out|timeout|socket hang up|fetch failed|network error|missing response|rate limit|too many requests|\b(429|502|503|504)\b|bad gateway|service unavailable|ECONNRESET|ETIMEDOUT/i;

/**
 * Whether `e` is a network hiccup worth retrying (timeout, dropped connection, 429/5xx), not an
 * answer from the chain. A revert is never transient: retrying it only sends the same call again.
 */
export function isTransientRpcError(e: unknown): boolean {
  const seen = new Set<unknown>();
  const visit = (v: unknown, depth: number): boolean => {
    if (v == null || depth > 6 || seen.has(v)) return false;
    if (typeof v === 'string') return TRANSIENT_TEXT.test(v);
    if (typeof v !== 'object') return false;
    seen.add(v);
    const o = v as Record<string, unknown>;
    if (o.code === 'CALL_EXCEPTION' || typeof o.revert === 'object') return false;
    if (typeof o.code === 'string' && TRANSIENT_CODES.has(o.code)) return true;
    if (typeof o.status === 'number' && (o.status === 429 || o.status >= 500)) return true;
    for (const k of ['message', 'shortMessage', 'error', 'info', 'cause', 'responseStatus'])
      if (k in o && visit(o[k], depth + 1)) return true;
    return false;
  };
  return visit(e, 0);
}

export interface ReadOptions {
  tries?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Runs a read, retrying it when the RPC times out or fails transiently. Other errors throw at once. */
export async function retryRead<T>(read: () => Promise<T>, o: ReadOptions = {}): Promise<T> {
  const tries = o.tries ?? READ_TRIES;
  const sleep = o.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (e) {
      if (attempt >= tries || !isTransientRpcError(e)) throw e;
      await sleep((o.delayMs ?? READ_RETRY_MS) * attempt);
    }
  }
}

export interface WaitOptions {
  polls?: number;
  pollMs?: number;
  maxPollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** What is awaited, for the error ("the auction to close"). */
  what?: string;
  /**
   * The block of the transaction the read must reflect (its receipt's blockNumber). The first reads
   * pass it as `blockTag`, so a node that has not seen the block fails instead of answering from an
   * older one; once a node has it, later polls read the latest state. 0 or absent: read the latest.
   */
  minBlock?: number;
  /** Called before each wait on stale state (the web shows "Waiting for the network…"). */
  onWait?: (attempt: number) => void;
}

/** A read that can be pinned to a block (`blockTag` undefined: the latest). */
export type BlockRead<T> = (blockTag?: number) => Promise<T>;

/** The wait before poll `attempt` (1-based): doubles from `base`, capped at `max`. */
export function backoffMs(attempt: number, base: number, max: number): number {
  return Math.min(max, base * 2 ** Math.max(0, attempt - 1));
}

/** The chain still shows the state from before a transaction after every poll: a friendly message. */
export class StaleChainError extends Error {
  readonly code = 'stale_chain';
  constructor(what: string, options?: { cause?: unknown }) {
    super(`Still waiting for ${what}: the network has not caught up yet. Wait a few seconds and try again.`);
    this.name = 'StaleChainError';
    if (options && 'cause' in options) (this as { cause?: unknown }).cause = options.cause;
  }
}

const BLOCK_NOT_READY = /header not found|unknown block|block not found|block .*not (?:yet )?(?:available|found|known)|cannot query unfinalized|requested block .*(?:greater|higher|ahead|future)|block number .*(?:greater|higher|ahead|future|exceeds)|after last accepted block|could not decode result data \(value="0x"/i;

/** Whether `e` says the node has not seen the pinned block yet (it lags): wait and ask again. */
export function isBlockNotReady(e: unknown): boolean {
  const seen = new Set<unknown>();
  const visit = (v: unknown, depth: number): boolean => {
    if (v == null || depth > 6 || seen.has(v)) return false;
    if (typeof v === 'string') return BLOCK_NOT_READY.test(v);
    if (typeof v !== 'object') return false;
    seen.add(v);
    const o = v as Record<string, unknown>;
    for (const k of ['message', 'shortMessage', 'error', 'info', 'cause', 'body'])
      if (k in o && visit(o[k], depth + 1)) return true;
    return false;
  };
  return visit(e, 0);
}

/** The block number of a receipt (ethers or viem), or undefined. */
export function receiptBlock(receipt: unknown): number | undefined {
  const n = (receipt as { blockNumber?: unknown } | null | undefined)?.blockNumber;
  if (typeof n === 'number' && Number.isFinite(n) && n > 0) return n;
  if (typeof n === 'bigint' && n > 0n) return Number(n);
  return undefined;
}

/**
 * The highest block this client's own transactions landed in. A contract wrapper notes each receipt
 * here; the flow passes `floor.block` as `minBlock` to its next read, which then reflects them.
 */
export class BlockFloor {
  block = 0;
  /** Raises the floor to the receipt's block; returns that block (undefined without one). */
  note(receipt: unknown): number | undefined {
    const b = receiptBlock(receipt);
    if (b !== undefined && b > this.block) this.block = b;
    return b;
  }
}

/**
 * Reads at `minBlock` (as blockTag) until the RPC has that block, so the answer reflects the
 * transaction mined there; without `minBlock`, a plain retried read. Throws StaleChainError when the
 * node never catches up within `polls`.
 */
export async function readAtBlock<T>(read: BlockRead<T>, minBlock: number | undefined, o: WaitOptions = {}): Promise<T> {
  if (!minBlock) return retryRead(() => read(), { sleep: o.sleep });
  const polls = o.polls ?? CHAIN_POLLS;
  const sleep = o.sleep ?? defaultSleep;
  for (let i = 1; ; i++) {
    try {
      return await retryRead(() => read(minBlock), { sleep });
    } catch (e) {
      // An RPC that cannot read at a block number (pruned, or no blockTag support): read the latest.
      if (!isBlockNotReady(e)) return retryRead(() => read(), { sleep });
      if (i >= polls) throw new StaleChainError(o.what ?? 'your last transaction', { cause: e });
      o.onWait?.(i);
      await sleep(backoffMs(i, o.pollMs ?? CHAIN_POLL_MS, o.maxPollMs ?? CHAIN_POLL_MAX_MS));
    }
  }
}

/**
 * Reads until `ready(value)` holds (each read retried as in retryRead), for state a transaction just
 * changed that a lagging RPC node may not show yet. With `minBlock`, reads are pinned to that block
 * until a node answers for it (see readAtBlock). Polls with backoff; throws StaleChainError once
 * `polls` reads have all been stale.
 */
export async function waitForChain<T>(read: BlockRead<T>, ready: (v: T) => boolean, o: WaitOptions = {}): Promise<T> {
  const polls = o.polls ?? CHAIN_POLLS;
  const sleep = o.sleep ?? defaultSleep;
  let pin = o.minBlock || undefined;
  for (let i = 1; ; i++) {
    let v: T | undefined;
    let got = false;
    try {
      v = await retryRead(() => read(pin), { sleep });
      got = true;
    } catch (e) {
      if (!pin) throw e;
      // Not "unknown block": an RPC that cannot read at a block number. Read the latest from now on.
      if (!isBlockNotReady(e)) {
        pin = undefined;
        v = await retryRead(() => read(), { sleep });
        got = true;
      }
    }
    if (got) {
      if (ready(v as T)) return v as T;
      // The pinned block answered and is still not ready: what we wait for lands later.
      pin = undefined;
    }
    if (i >= polls) throw new StaleChainError(o.what ?? 'the chain to update');
    o.onWait?.(i);
    await sleep(backoffMs(i, o.pollMs ?? CHAIN_POLL_MS, o.maxPollMs ?? CHAIN_POLL_MAX_MS));
  }
}

/**
 * Custom errors the contracts revert with when the caller saw a state the chain has moved past, or
 * not reached yet: the status gates, "unknown id" right after a create, "not your turn" while the
 * round still shows unresolved, the cSKIRM operator approval just sent, and the time gates (a lagging
 * node's latest block is older). Each is worth asking again a few seconds later.
 */
export const STALE_REVERTS: Readonly<Record<string, string>> = {
  WrongStatus: '0x359011cc',
  NotRevealed: '0x20df6573',
  NotAwaitingReveal: '0x0aebea36',
  NotYourTurn: '0xe60c8f58',
  NotPlayer: '0x87080b97',
  MatchNotSettled: '0x6d16ad4e',
  NoTierPending: '0xf1480ad6',
  NotRegistered: '0xbfc6c337',
  NotABidder: '0xcde4f7e8',
  NotAPredictor: '0xe7ea8fda',
  UnknownAuction: '0x4c6a6e54',
  UnknownGame: '0xc006e93f',
  UnknownMarket: '0x64d7c3f1',
  UnknownMatch: '0x9634be18',
  DropOutOfOrder: '0x92c77128',
  ERC7984UnauthorizedSpender: '0x79f2cb38',
  AuctionStillOpen: '0x4026bda0',
  StillOpen: '0xe0416461',
  LockStillOpen: '0xfcea2571',
  DeadlineNotReached: '0xbd5145db',
  RevealNotDue: '0x9000f869',
  SettleStillOpen: '0x8cae89e7',
  DropNotDue: '0x85b2f3d1',
  NotStale: '0x8e856933',
};

const STALE_NAME = new RegExp(`\\b(${Object.keys(STALE_REVERTS).join('|')})\\b`);
// A selector at the start of revert data ("0x359011cc…"), also inside a JSON-RPC body or message.
const STALE_SELECTOR = new RegExp(`(?<![0-9a-f])0x(${Object.values(STALE_REVERTS).map((x) => x.slice(2)).join('|')})`, 'i');

/**
 * Whether `e` is a revert with one of STALE_REVERTS: by decoded name (ethers' `revert.name`, a
 * message) or by the raw selector in the revert data. A mined transaction's revert (it has a
 * receipt) is never stale: that is the chain's answer.
 */
export function isStaleRevert(e: unknown): boolean {
  const seen = new Set<unknown>();
  const visit = (v: unknown, depth: number): boolean => {
    if (v == null || depth > 6 || seen.has(v)) return false;
    if (typeof v === 'string') return STALE_NAME.test(v) || STALE_SELECTOR.test(v);
    if (typeof v !== 'object') return false;
    seen.add(v);
    const o = v as Record<string, unknown>;
    if (depth === 0 && o.receipt) return false;
    for (const k of ['message', 'shortMessage', 'reason', 'data', 'name', 'errorName', 'revert', 'error', 'info', 'cause', 'originalError', 'body'])
      if (k in o && visit(o[k], depth + 1)) return true;
    return false;
  };
  return visit(e, 0);
}

export interface StaleOptions {
  tries?: number;
  delayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Called before each wait (the web shows "Waiting for the network…"). */
  onWait?: (attempt: number, e: unknown) => void;
}

/**
 * Runs `fn` (a gas estimate, a static call, or a send whose estimate runs before anything is
 * signed), and runs it again with backoff while it reverts with a stale-state error. After `tries`
 * the last error is thrown as is. Any other error is thrown at once: a send is never repeated
 * once it could have reached the chain.
 */
export async function retryStale<T>(fn: () => Promise<T>, o: StaleOptions = {}): Promise<T> {
  const tries = o.tries ?? STALE_TRIES;
  const sleep = o.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= tries || !isStaleRevert(e)) throw e;
      o.onWait?.(attempt, e);
      await sleep(backoffMs(attempt, o.delayMs ?? STALE_RETRY_MS, o.maxDelayMs ?? STALE_RETRY_MAX_MS));
    }
  }
}

/** Whether an FHE handle is the zero handle (never set, or a stale read of one just set). */
export function isZeroHandleHex(handle: unknown): boolean {
  return /^0x0{64}$/i.test(String(handle));
}

/** Whether every handle is set, so the relayer can decrypt them. An empty list is not ready. */
export function handlesSet(handles: readonly unknown[]): boolean {
  return handles.length > 0 && handles.every((h) => !isZeroHandleHex(h));
}

/** Reads FHE handles until none is zero (see waitForChain). */
export function waitForHandles<H>(read: BlockRead<readonly H[]>, o: WaitOptions = {}): Promise<readonly H[]> {
  return waitForChain(read, handlesSet, { what: 'the encrypted values to be stored on chain', ...o });
}
