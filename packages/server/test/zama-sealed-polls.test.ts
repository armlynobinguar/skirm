import { describe, expect, it } from 'vitest';
import {
  ContractPollOperator,
  createPollOperator,
  parseChainPoll,
  pollsAddress,
  sealedPollId,
  weeklyPollPass,
  type ChainPoll,
  type PollOperator,
  type PollsContract,
} from '../src/zama/sealed-polls';

const ADDR = '0x00000000000000000000000000000000000000ee';
const H = ['0x' + 'a'.repeat(64), '0x' + 'b'.repeat(64), '0x' + 'c'.repeat(64)];
const KEY = '0x' + '1'.repeat(64);
const quiet = { info: () => undefined, warn: () => undefined };

/** A SealedPolls fake: records every call. */
function fakeContract() {
  const calls: unknown[][] = [];
  const tx = (name: string, ...args: unknown[]) => {
    calls.push([name, ...args]);
    return Promise.resolve({ hash: `0x${name}`, wait: async () => undefined });
  };
  const contract: PollsContract = {
    async getPoll() {
      return { endTime: 100n, status: 2n, voters: 3n, title: 'Skill of the week', labels: ['a', 'b', 'c'], results: [] };
    },
    async tallyHandles() {
      return H;
    },
    createPoll: (id, title, labels, end, allowlistOnly) => tx('createPoll', id, title, labels, end, allowlistOnly),
    close: (id) => tx('close', id),
    finalize: (id, clear, proof) => tx('finalize', id, clear, proof),
  };
  return { contract, calls };
}

const none: ChainPoll = { status: 'none', endTime: 0, voters: 0, title: '', labels: [], results: [] };

/** A PollOperator fake over a map of polls by id. */
function fakeOperator(polls: Record<string, Partial<ChainPoll>>) {
  const calls: unknown[][] = [];
  const op: PollOperator = {
    address: ADDR,
    read: async (id) => ({ ...none, ...polls[id] }),
    create: async (id, title, labels, endTime) => {
      calls.push(['create', id, title, labels, endTime]);
      return '0xcreate';
    },
    close: async (id) => {
      calls.push(['close', id]);
      return '0xclose';
    },
    finalize: async (id) => {
      calls.push(['finalize', id]);
      return { txHash: '0xfinalize', results: [2, 1] };
    },
  };
  return { op, calls };
}

// Tuesday of ISO week 2026-W49; the week ends Monday 7 December 00:00 UTC.
const NOW = Date.parse('2026-12-01T10:00:00Z');
const WEEK_END = Date.parse('2026-12-07T00:00:00Z') / 1000;
const THIS = sealedPollId('skill-of-the-week', '2026-W49');
const LAST = sealedPollId('skill-of-the-week', '2026-W48');

describe('sealed polls operator', () => {
  it('derives the poll id from the kind and ISO week, and parses the poll tuple', () => {
    expect(THIS).toMatch(/^0x[0-9a-f]{64}$/);
    expect(THIS).not.toBe(LAST);
    expect(parseChainPoll({ endTime: 9n, status: 3n, voters: 4n, title: 't', labels: ['x', 'y'], results: [3n, 1n] })).toEqual({
      status: 'finalized',
      endTime: 9,
      voters: 4,
      title: 't',
      labels: ['x', 'y'],
      results: [3, 1],
    });
  });

  it('opens an open-to-anyone poll and closes it', async () => {
    const { contract, calls } = fakeContract();
    const op = new ContractPollOperator(ADDR.toUpperCase().replace('0X', '0x'), contract, async () => {
      throw new Error('no relayer needed');
    });
    expect(op.address).toBe(ADDR);
    expect(await op.create(KEY, 'Skill of the week', ['a', 'b'], 1234)).toBe('0xcreatePoll');
    expect(await op.close(KEY)).toBe('0xclose');
    expect(calls).toEqual([
      ['createPoll', KEY, 'Skill of the week', ['a', 'b'], 1234, false],
      ['close', KEY],
    ]);
    expect((await op.read(KEY)).status).toBe('closing');
  });

  it('finalizes with the relayer’s KMS proof and returns the totals in option order', async () => {
    const { contract, calls } = fakeContract();
    const relayer = async () => ({
      publicDecrypt: async (handles: string[]) => {
        expect(handles).toEqual(H);
        return { clearValues: { [H[2]!.toUpperCase()]: 1n, [H[0]!]: 4n, [H[1]!]: 0n }, abiEncodedClearValues: '0xclear', decryptionProof: '0xproof' };
      },
    });
    const op = new ContractPollOperator(ADDR, contract, relayer);
    expect(await op.finalize(KEY)).toEqual({ txHash: '0xfinalize', results: [4, 0, 1] });
    expect(calls).toEqual([['finalize', KEY, '0xclear', '0xproof']]);
  });

  it('is off without ZAMA_ENABLED, a deployed address or a valid key (never logging the key)', () => {
    const warned: string[] = [];
    const log = { warn: (m: string) => warned.push(m) };
    expect(createPollOperator({ ZAMA_POLLS_ADDRESS: ADDR }, log)).toBeNull();
    expect(createPollOperator({ ZAMA_ENABLED: '1', ZAMA_POLLS_ADDRESS: ADDR }, log)).toBeNull();
    expect(createPollOperator({ ZAMA_ENABLED: '1', ZAMA_POLLS_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: 'nope-secret' }, log)).toBeNull();
    expect(warned).toHaveLength(2);
    expect(warned.join(' ')).not.toContain('nope-secret');
    const op = createPollOperator({ ZAMA_ENABLED: '1', ZAMA_POLLS_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: '0x' + '4'.repeat(64) }, log);
    expect(op?.address).toBe(ADDR);
    expect(pollsAddress({ ZAMA_POLLS_ADDRESS: 'bad' })).toBeNull(); // not deployed yet: no fallback address
  });
});

describe('weekly poll pass', () => {
  it("opens this week's poll with the top options, trimmed and de-duplicated, ending at the week's end", async () => {
    const { op, calls } = fakeOperator({});
    const long = 'A skill name that is far too long for a label';
    const out = await weeklyPollPass({ operator: op, options: async () => ['Gap Sealer', 'Gap Sealer', long, ...'abcdefgh'.split('')], now: () => NOW, log: quiet });
    expect(out).toEqual({ week: '2026-W49', created: '0xcreate' });
    const [, id, title, labels, endTime] = calls[0] as [string, string, string, string[], number];
    expect(id).toBe(THIS);
    expect(title).toBe('Skill of the week');
    expect(labels).toHaveLength(8);
    expect(labels[0]).toBe('Gap Sealer');
    expect(new TextEncoder().encode(labels[1]!).length).toBeLessThanOrEqual(32);
    expect(endTime).toBe(WEEK_END);
  });

  it('does nothing more once this week is open, and waits with fewer than two options', async () => {
    const open = fakeOperator({ [THIS]: { status: 'open', endTime: WEEK_END } });
    expect(await weeklyPollPass({ operator: open.op, options: async () => ['a', 'b'], now: () => NOW, log: quiet })).toEqual({ week: '2026-W49' });
    expect(open.calls).toEqual([]);
    const warned: string[] = [];
    const thin = fakeOperator({});
    await weeklyPollPass({ operator: thin.op, options: async () => ['only one'], now: () => NOW, log: { ...quiet, warn: (m) => warned.push(m) } });
    expect(thin.calls).toEqual([]);
    expect(warned).toEqual(['poll not opened: fewer than two options']);
  });

  it("closes last week's poll once it has ended, then finalizes it on the next pass", async () => {
    const ended = fakeOperator({ [LAST]: { status: 'open', endTime: WEEK_END - 7 * 86_400 }, [THIS]: { status: 'open' } });
    expect(await weeklyPollPass({ operator: ended.op, options: async () => [], now: () => NOW, log: quiet })).toEqual({ week: '2026-W49', closed: '0xclose' });
    const closing = fakeOperator({ [LAST]: { status: 'closing' }, [THIS]: { status: 'open' } });
    expect(await weeklyPollPass({ operator: closing.op, options: async () => [], now: () => NOW, log: quiet })).toEqual({
      week: '2026-W49',
      finalized: { txHash: '0xfinalize', results: [2, 1] },
    });
    expect(closing.calls).toEqual([['finalize', LAST]]);
    const done = fakeOperator({ [LAST]: { status: 'finalized' }, [THIS]: { status: 'open' } });
    await weeklyPollPass({ operator: done.op, options: async () => [], now: () => NOW, log: quiet });
    expect(done.calls).toEqual([]);
  });

  it('does not open a poll in the last hour of the week', async () => {
    const { op, calls } = fakeOperator({});
    await weeklyPollPass({ operator: op, options: async () => ['a', 'b'], now: () => (WEEK_END - 1800) * 1000, log: quiet });
    expect(calls).toEqual([]);
  });
});
