import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, rpcUrl: '', explorerUrl: '', contracts: { credits: null, match: null, draft: null } },
}));

import { FALLBACK_POLLS } from '@/features/zama/sealed/sealed';
import { DRAFT_WINDOW_S, DraftError, draftAddress, pickValues, sealDraftPicks, type ChainDraft, type SealedDraftApi } from './sealedDraft';

const ZERO = `0x${'0'.repeat(40)}`;
const ME = '0x00000000000000000000000000000000000000Aa';
const RIVAL = '0x00000000000000000000000000000000000000bb';
const NOW = 1_800_000_000;

/** An in-memory SealedDraft: `hooks.onRead` scripts what the other client does on each read. */
function fakeChain(init: Partial<ChainDraft> = {}) {
  const d: ChainDraft = { status: 'none', players: [ZERO, ZERO], picked: [false, false], poolSizes: [0, 0], picks: 0, deadline: 0, ...init };
  const calls: string[] = [];
  let reads = 0;
  const hooks: { onRead?: (d: ChainDraft, n: number) => void } = {};
  const api: SealedDraftApi = {
    read: vi.fn(async () => {
      hooks.onRead?.(d, ++reads);
      return { ...d, players: [...d.players] as [string, string], picked: [...d.picked] as [boolean, boolean] };
    }),
    create: vi.fn(async (_key, poolSizes, picks, windowS) => {
      calls.push(`create:${poolSizes.join(',')}:${picks}:${windowS}`);
      if (d.status !== 'none') throw new Error('DraftExists');
      Object.assign(d, { status: 'open', poolSizes, picks, deadline: NOW + windowS });
    }),
    submit: vi.fn(async (_key, side, enc) => {
      calls.push(`submit:${side}:${enc.handles.length}`);
      d.players[side] = ME.toLowerCase();
      d.picked[side] = true;
    }),
    reveal: vi.fn(async () => {
      calls.push('reveal');
      if (d.status !== 'open') throw new Error('WrongStatus');
      d.status = 'revealing';
    }),
    revealHandles: vi.fn(async () => [`0x${'1'.padStart(64, '0')}` as const]),
    finalize: vi.fn(async (_key, clear, proof) => {
      calls.push(`finalize:${clear}:${proof}`);
      d.status = 'revealed';
      return '0xf1' as const;
    }),
    revealed: vi.fn(async () => [[2, 0, 0], [1, 0, 0]] as [number[], number[]]),
  };
  return { d, api, calls, hooks };
}

function fakeInstance() {
  const added: bigint[] = [];
  return {
    added,
    createEncryptedInput: vi.fn(() => {
      const input = {
        add8: (v: bigint) => (added.push(v), input),
        encrypt: async () => ({ handles: added.map((_, i) => new Uint8Array(32).fill(i + 1)), inputProof: new Uint8Array([0xab]) }),
      };
      return input;
    }),
    publicDecrypt: vi.fn(async (handles: string[]) => ({
      clearValues: Object.fromEntries(handles.map((h) => [h, 0n])),
      abiEncodedClearValues: '0xc1ea' as const,
      decryptionProof: '0x9f00' as const,
    })),
  };
}

const base = (api: SealedDraftApi, instance: ReturnType<typeof fakeInstance>, team: 'A' | 'B' = 'A', now = () => NOW) => ({
  api,
  instance: instance as never,
  contract: '0x0000000000000000000000000000000000000001',
  user: ME,
  matchId: 'mat_draft',
  team,
  poolSizes: [3, 2] as [number, number],
  picks: 1,
  values: [2, 0, 0],
  sleep: async () => {},
  now,
});

describe('pickValues', () => {
  const pool = [{ skillId: 'skl_a' }, { skillId: 'skl_b' }, { skillId: 'skl_c' }];
  it('turns skill ids into 1-based pool indexes, passes into 0, padded to three', () => {
    expect(pickValues(pool, ['skl_b'])).toEqual([2, 0, 0]);
    expect(pickValues(pool, [null])).toEqual([0, 0, 0]);
    expect(pickValues(pool, ['skl_c', 'skl_nope', 'skl_a', 'skl_b'])).toEqual([3, 0, 1]);
  });
});

describe('draftAddress', () => {
  it('says SealedDraft is not deployed when no address is configured', () => {
    expect(() => draftAddress()).toThrow(/not deployed/);
  });
});

describe('sealDraftPicks', () => {
  it('opens the draft, encrypts the picks in the browser, and reveals once both picked (team A)', async () => {
    const c = fakeChain();
    const inst = fakeInstance();
    const steps: string[] = [];
    c.hooks.onRead = (d, n) => {
      // The rival picks on chain a couple of reads after us.
      if (n === 4) {
        d.players[1] = RIVAL;
        d.picked[1] = true;
      }
    };
    const res = await sealDraftPicks({ ...base(c.api, inst), onStep: (s) => steps.push(s) });
    expect(c.calls[0]).toBe(`create:3,2:1:${DRAFT_WINDOW_S}`);
    expect(c.calls[1]).toBe('submit:0:3');
    // Three uint8 under one proof: the pick, padded with passes.
    expect(inst.added).toEqual([2n, 0n, 0n]);
    expect(c.calls.slice(2)).toEqual(['reveal', 'finalize:0xc1ea:0x9f00']);
    expect(steps).toEqual(['create', 'encrypt', 'submit', 'waiting', 'reveal', 'finalize', 'revealed']);
    expect(res.finalizeTx).toBe('0xf1');
    expect(res.revealed).toEqual([
      [2, 0, 0],
      [1, 0, 0],
    ]);
  });

  it('lets team A reveal on the deadline when the rival never picks', async () => {
    const c = fakeChain({ status: 'open', poolSizes: [3, 2], picks: 1, deadline: NOW + 10 });
    let t = NOW;
    const res = await sealDraftPicks({ ...base(c.api, fakeInstance(), 'A', () => t), sleep: async () => void (t += 6) });
    expect(c.d.picked).toEqual([true, false]);
    expect(c.calls).toEqual(['submit:0:3', 'reveal', 'finalize:0xc1ea:0x9f00']);
    expect(res.draft.status).toBe('revealed');
  });

  it('has team B wait for team A, then step in after a few polls', async () => {
    const c = fakeChain({ status: 'open', poolSizes: [3, 2], picks: 1, deadline: NOW + 90, players: [RIVAL, ZERO], picked: [true, false] });
    await sealDraftPicks(base(c.api, fakeInstance(), 'B'));
    const revealAt = c.calls.indexOf('reveal');
    expect(revealAt).toBe(1);
    expect((c.api.read as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(FALLBACK_POLLS);
  });

  it('refuses a seat someone else holds, and a closed window', async () => {
    const taken = fakeChain({ status: 'open', poolSizes: [3, 2], picks: 1, deadline: NOW + 90, players: [RIVAL, ZERO] });
    await expect(sealDraftPicks(base(taken.api, fakeInstance()))).rejects.toMatchObject({ code: 'seat_taken' });
    const closed = fakeChain({ status: 'open', poolSizes: [3, 2], picks: 1, deadline: NOW - 1 });
    await expect(sealDraftPicks(base(closed.api, fakeInstance()))).rejects.toBeInstanceOf(DraftError);
    expect(closed.calls).toEqual([]);
  });

  it('stops when aborted', async () => {
    const c = fakeChain({ status: 'open', poolSizes: [3, 2], picks: 1, deadline: NOW + 90 });
    const ctl = new AbortController();
    const p = sealDraftPicks({ ...base(c.api, fakeInstance()), signal: ctl.signal, sleep: async () => ctl.abort() });
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
  });
});
