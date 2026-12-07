// Pure helpers and the close / finalize driver of the community vote, with the chain faked.
import { describe, expect, it, vi } from 'vitest';
import { closeAndFinalize, parsePoll, pollKey, pollPhase, sealedVotesLabel, weeklyPollKeys, type ChainPoll, type PollsApi } from './polls';

vi.mock('@/lib/zama/fhe', async (orig) => ({
  ...(await orig<typeof import('@/lib/zama/fhe')>()),
  publicDecrypt: vi.fn(async () => ({ values: [2n, 1n], abiEncodedClearValues: '0xclear', decryptionProof: '0xproof' })),
}));

const H = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as `0x${string}`;
const base: ChainPoll = { status: 'open', endTime: 1000, allowlistOnly: false, voters: 3, title: 'Skill of the week', labels: ['a', 'b'], results: [] };

describe('community vote helpers', () => {
  it('keys the weekly poll the way the worker does', () => {
    const keys = weeklyPollKeys(Date.parse('2026-12-01T10:00:00Z'));
    expect(keys.current.week).toBe('2026-W49');
    expect(keys.previous.week).toBe('2026-W48');
    expect(keys.current.id).toBe(pollKey('2026-W49'));
    expect(keys.current.id).toMatch(/^0x[0-9a-f]{64}$/);
    expect(keys.current.id).not.toBe(keys.previous.id);
  });

  it('parses the poll tuple', () => {
    expect(parsePoll({ endTime: 5n, status: 3n, allowlistOnly: false, voters: 2n, title: 't', labels: ['x', 'y'], results: [1n, 1n] })).toEqual({
      status: 'finalized',
      endTime: 5,
      allowlistOnly: false,
      voters: 2,
      title: 't',
      labels: ['x', 'y'],
      results: [1, 1],
    });
  });

  it('moves to "ending" at the end time, before anyone closes on chain', () => {
    expect(pollPhase(null, 0)).toBe('none');
    expect(pollPhase({ status: 'open', endTime: 1000 }, 999)).toBe('open');
    expect(pollPhase({ status: 'open', endTime: 1000 }, 1000)).toBe('ending');
    expect(pollPhase({ status: 'closing', endTime: 1000 }, 1200)).toBe('ending');
    expect(pollPhase({ status: 'finalized', endTime: 1000 }, 1200)).toBe('finalized');
  });

  it('labels the public count', () => {
    expect(sealedVotesLabel(0)).toBe('No votes yet');
    expect(sealedVotesLabel(1)).toBe('1 sealed vote');
    expect(sealedVotesLabel(12)).toBe('12 sealed votes');
  });

  it('closes an ended poll, then finalizes it with the KMS-proven totals', async () => {
    let poll: ChainPoll = { ...base };
    const api: PollsApi = {
      get: vi.fn(async () => poll),
      ballotOf: vi.fn(),
      isEligible: vi.fn(),
      tallyHandles: vi.fn(async () => [H(1), H(2)]),
      finalizeTx: vi.fn(),
      vote: vi.fn(),
      close: vi.fn(async () => {
        poll = { ...poll, status: 'closing' };
        return '0xclose';
      }),
      finalize: vi.fn(async () => {
        poll = { ...poll, status: 'finalized', results: [2, 1] };
        return '0xfinalize';
      }),
    };
    const out = await closeAndFinalize(api, {} as never, H(9), { sleep: async () => undefined });
    expect(api.close).toHaveBeenCalledWith(H(9));
    expect(api.finalize).toHaveBeenCalledWith(H(9), '0xclear', '0xproof');
    expect(out.results).toEqual([2, 1]);
    // Already finalized by someone else: nothing to send.
    vi.mocked(api.close).mockClear();
    await closeAndFinalize(api, {} as never, H(9), { sleep: async () => undefined });
    expect(api.close).not.toHaveBeenCalled();
  });
});
