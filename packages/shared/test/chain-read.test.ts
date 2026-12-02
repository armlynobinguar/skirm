import { describe, expect, it, vi } from 'vitest';
import {
  BlockFloor,
  STALE_REVERTS,
  STALE_TRIES,
  StaleChainError,
  backoffMs,
  handlesSet,
  isBlockNotReady,
  isStaleRevert,
  isTransientRpcError,
  readAtBlock,
  receiptBlock,
  retryRead,
  retryStale,
  waitForChain,
  waitForHandles,
} from '../src/chain-read';

const noSleep = async () => {};
const ZERO = `0x${'0'.repeat(64)}`;
const SET = `0x${'ab'.repeat(32)}`;
const timeout = () => Object.assign(new Error('request timeout (code=TIMEOUT, version=6.17.0)'), { code: 'TIMEOUT' });

describe('chain reads', () => {
  it('tells RPC hiccups from answers', () => {
    expect(isTransientRpcError(timeout())).toBe(true);
    expect(isTransientRpcError(new Error('fetch failed', { cause: { code: 'ECONNRESET' } }))).toBe(true);
    expect(isTransientRpcError({ status: 503 })).toBe(true);
    expect(isTransientRpcError(new Error('server response 429 Too Many Requests'))).toBe(true);
    expect(isTransientRpcError(Object.assign(new Error('execution reverted: WrongStatus'), { code: 'CALL_EXCEPTION' }))).toBe(false);
    expect(isTransientRpcError(new Error('not your turn'))).toBe(false);
    expect(isTransientRpcError(undefined)).toBe(false);
  });

  it('retries a read that timed out, and stops at once on a revert', async () => {
    const read = vi.fn().mockRejectedValueOnce(timeout()).mockResolvedValueOnce(7);
    await expect(retryRead(read, { sleep: noSleep })).resolves.toBe(7);
    expect(read).toHaveBeenCalledTimes(2);

    const revert = vi.fn().mockRejectedValue(Object.assign(new Error('reverted'), { code: 'CALL_EXCEPTION' }));
    await expect(retryRead(revert, { sleep: noSleep })).rejects.toThrow('reverted');
    expect(revert).toHaveBeenCalledTimes(1);

    const down = vi.fn().mockRejectedValue(timeout());
    await expect(retryRead(down, { sleep: noSleep, tries: 3 })).rejects.toThrow('timeout');
    expect(down).toHaveBeenCalledTimes(3);
  });

  it('waits past a stale read until the state shows the transaction', async () => {
    const read = vi.fn().mockResolvedValueOnce('open').mockRejectedValueOnce(timeout()).mockResolvedValueOnce('open').mockResolvedValueOnce('closed');
    await expect(waitForChain(read, (s) => s !== 'open', { sleep: noSleep })).resolves.toBe('closed');
    await expect(waitForChain(async () => 'open', (s) => s !== 'open', { sleep: noSleep, polls: 3, what: 'the market to close' })).rejects.toThrow(
      'the market to close',
    );
  });

  it('waits for non-zero handles before a reveal', async () => {
    expect(handlesSet([SET, SET])).toBe(true);
    expect(handlesSet([SET, ZERO])).toBe(false);
    expect(handlesSet([])).toBe(false);
    const read = vi.fn().mockResolvedValueOnce([ZERO, ZERO]).mockResolvedValueOnce([SET, SET]);
    await expect(waitForHandles(read, { sleep: noSleep })).resolves.toEqual([SET, SET]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe('stale state after a transaction', () => {
  const headerNotFound = () => Object.assign(new Error('could not coalesce error (error={ "code": -32000, "message": "header not found" })'), { code: 'UNKNOWN_ERROR' });
  // An ethers v6 gas-estimate revert: custom errors are left as raw data.
  const wrongStatus = () =>
    Object.assign(new Error('execution reverted (unknown custom error) (action="estimateGas", data="0x359011cc0000000000000000000000000000000000000000000000000000000000000001")'), {
      code: 'CALL_EXCEPTION',
      data: `${STALE_REVERTS.WrongStatus}${'0'.repeat(63)}1`,
    });

  it('backs off with a cap', () => {
    expect([1, 2, 3, 4, 5].map((i) => backoffMs(i, 1_000, 4_000))).toEqual([1_000, 2_000, 4_000, 4_000, 4_000]);
  });

  it('keeps the highest receipt block', () => {
    const floor = new BlockFloor();
    expect(floor.note({ blockNumber: 12 })).toBe(12);
    floor.note({ blockNumber: 10n });
    floor.note(null);
    expect(floor.block).toBe(12);
    expect(receiptBlock({ blockNumber: 13n })).toBe(13);
    expect(receiptBlock({})).toBeUndefined();
  });

  it('tells a lagging node from other errors', () => {
    expect(isBlockNotReady(headerNotFound())).toBe(true);
    expect(isBlockNotReady(new Error('unknown block'))).toBe(true);
    expect(isBlockNotReady({ info: { error: { message: 'block not found' } } })).toBe(true);
    expect(isBlockNotReady(wrongStatus())).toBe(false);
    expect(isBlockNotReady(timeout())).toBe(false);
  });

  it('spots stale-state reverts by selector, by name, or deep in a wallet error', () => {
    expect(isStaleRevert(wrongStatus())).toBe(true);
    expect(isStaleRevert({ revert: { name: 'NotAwaitingReveal', args: [] } })).toBe(true);
    expect(isStaleRevert(new Error('execution reverted: NoTierPending(0x11)'))).toBe(true);
    // MetaMask: the revert data sits in the JSON-RPC body of a nested error.
    expect(isStaleRevert({ code: -32603, data: { originalError: { code: 3, data: '0x0aebea36', message: 'execution reverted' } } })).toBe(true);
    expect(isStaleRevert({ info: { error: { body: '{"error":{"code":3,"data":"0xe60c8f58"}}' } } })).toBe(true);
    // Not stale: other reverts, a rejection, a timeout, and a mined transaction's revert.
    expect(isStaleRevert(Object.assign(new Error('execution reverted'), { data: '0xbc184169' }))).toBe(false);
    expect(isStaleRevert(Object.assign(new Error('rejected'), { code: 4001 }))).toBe(false);
    expect(isStaleRevert(timeout())).toBe(false);
    expect(isStaleRevert(Object.assign(wrongStatus(), { receipt: { status: 0 } }))).toBe(false);
  });

  it('retries a gas estimate that reverted on stale state, then succeeds', async () => {
    const estimate = vi.fn().mockRejectedValueOnce(wrongStatus()).mockResolvedValueOnce(21_000n);
    const waits: number[] = [];
    const onWait = vi.fn();
    await expect(retryStale(estimate, { sleep: async (ms) => void waits.push(ms), onWait })).resolves.toBe(21_000n);
    expect(estimate).toHaveBeenCalledTimes(2);
    expect(onWait).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([1_500]);
  });

  it('gives up after the cap with the original revert, and never retries other errors', async () => {
    const waits: number[] = [];
    const stuck = vi.fn().mockRejectedValue(wrongStatus());
    await expect(retryStale(stuck, { sleep: async (ms) => void waits.push(ms) })).rejects.toMatchObject({ code: 'CALL_EXCEPTION' });
    expect(stuck).toHaveBeenCalledTimes(STALE_TRIES);
    expect(waits).toEqual([1_500, 3_000, 6_000]);

    const rejected = vi.fn().mockRejectedValue(Object.assign(new Error('User denied'), { code: 4001 }));
    await expect(retryStale(rejected, { sleep: noSleep })).rejects.toThrow('User denied');
    expect(rejected).toHaveBeenCalledTimes(1);
  });

  it('reads at the receipt block once the node has it (stale, then fresh)', async () => {
    const tags: (number | undefined)[] = [];
    let calls = 0;
    const read = vi.fn(async (tag?: number) => {
      tags.push(tag);
      if (++calls === 1) throw headerNotFound();
      return 'closed';
    });
    const onWait = vi.fn();
    await expect(readAtBlock(read, 42, { sleep: noSleep, onWait })).resolves.toBe('closed');
    expect(tags).toEqual([42, 42]);
    expect(onWait).toHaveBeenCalledTimes(1);
    // No block: a plain read at the latest.
    tags.length = 0;
    await readAtBlock(read, undefined, { sleep: noSleep });
    expect(tags).toEqual([undefined]);
  });

  it('gives up on a node that never catches up, with a friendly error', async () => {
    const read = vi.fn().mockRejectedValue(headerNotFound());
    const err = await readAtBlock(read, 42, { sleep: noSleep, polls: 3, what: 'the auction to close' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StaleChainError);
    expect((err as Error).message).toMatch(/^Still waiting for the auction to close: the network has not caught up yet/);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('falls back to the latest state on an RPC that cannot read at a block', async () => {
    const read = vi.fn(async (tag?: number) => {
      if (tag !== undefined) throw new Error('missing trie node');
      return 7;
    });
    await expect(readAtBlock(read, 42, { sleep: noSleep })).resolves.toBe(7);
  });

  it('waits for a state pinned at the receipt block, then polls the latest', async () => {
    const tags: (number | undefined)[] = [];
    const answers: (Error | string)[] = [headerNotFound(), 'open', 'open', 'closed'];
    const read = async (tag?: number) => {
      tags.push(tag);
      const a = answers.shift()!;
      if (a instanceof Error) throw a;
      return a;
    };
    const waits: number[] = [];
    await expect(waitForChain(read, (s) => s === 'closed', { minBlock: 42, sleep: async (ms) => void waits.push(ms) })).resolves.toBe('closed');
    expect(tags).toEqual([42, 42, undefined, undefined]);
    expect(waits).toEqual([1_000, 2_000, 4_000]);
  });
});
