import { BlockFloor } from '@skirm/shared';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, rpcUrl: '', explorerUrl: '', contracts: { credits: null, match: null } },
}));

import { FALLBACK_POLLS, SealError, matchAddress, sealLoadout, sealedMatchKey, sideOf, type ChainMatch, type ChainStatus, type SkirmMatchApi } from './sealed';

const ZERO = `0x${'0'.repeat(40)}`;
const ME = '0x00000000000000000000000000000000000000Aa';
const RIVAL = '0x00000000000000000000000000000000000000bb';
const VALUES = [2, 1, 0, 3, 1, 0, 1, 2, 0];

/** An in-memory SkirmMatch: `rival` scripts what the other client does on each read. */
function fakeChain(init: Partial<ChainMatch> = {}) {
  const m: ChainMatch = { status: 'none', players: [ZERO, ZERO], locked: [false, false], lockDeadline: 0, minStake: 0n, ...init };
  const calls: string[] = [];
  let reads = 0;
  const hooks: { onRead?: (m: ChainMatch, n: number) => void } = {};
  const api: SkirmMatchApi = {
    read: vi.fn(async () => {
      hooks.onRead?.(m, ++reads);
      return { ...m, players: [...m.players] as [string, string], locked: [...m.locked] as [boolean, boolean] };
    }),
    create: vi.fn(async (_key, _window, minStake) => {
      calls.push(`create:${minStake}`);
      if (m.status !== 'none') throw new Error('MatchExists');
      m.status = 'open';
      m.minStake = minStake;
    }),
    submit: vi.fn(async (_key, side, enc) => {
      calls.push(`submit:${side}:${enc.handles.length}`);
      m.players[side] = ME.toLowerCase();
      m.locked[side] = true;
      if (m.locked[0] && m.locked[1]) m.status = 'locked';
    }),
    reveal: vi.fn(async () => {
      calls.push('reveal');
      if (m.status !== 'locked') throw new Error('WrongStatus');
      m.status = 'revealing';
    }),
    revealHandles: vi.fn(async () => Array.from({ length: 18 }, (_, i) => `0x${String(i + 1).padStart(64, '0')}` as const)),
    finalize: vi.fn(async (_key, clear, proof) => {
      calls.push(`finalize:${clear}:${proof}`);
      m.status = 'revealed';
    }),
  };
  const set = (status: ChainStatus) => (m.status = status);
  return { m, api, calls, hooks, set };
}

function fakeInstance() {
  const added: bigint[] = [];
  const added64: bigint[] = [];
  return {
    added,
    added64,
    createEncryptedInput: vi.fn(() => {
      const input = {
        add8: (v: bigint) => (added.push(v), input),
        add64: (v: bigint) => (added64.push(v), added.push(v), input),
        encrypt: async () => ({ handles: added.map((_, i) => new Uint8Array(32).fill(i + 1)), inputProof: new Uint8Array([0xab]) }),
      };
      return input;
    }),
    publicDecrypt: vi.fn(async (handles: string[]) => ({
      clearValues: Object.fromEntries(handles.map((h) => [h, 0n])),
      abiEncodedClearValues: '0xc1ea' as const,
      decryptionProof: '0x9f00' as const,
    })),
  } as const;
}

const base = (api: SkirmMatchApi, instance: ReturnType<typeof fakeInstance>, team: 'A' | 'B' = 'A') => ({
  api,
  instance: instance as never,
  contract: '0x0000000000000000000000000000000000000001',
  user: ME,
  matchId: 'mat_seal',
  team,
  values: VALUES,
  pollMs: 0,
  sleep: async () => {},
});

describe('sealed helpers', () => {
  it('derives the match key from the off-chain id and maps teams to sides', () => {
    expect(sealedMatchKey('')).toBe('0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
    expect(sideOf('A')).toBe(0);
    expect(sideOf('B')).toBe(1);
  });

  it('says when SkirmMatch is not deployed', () => {
    expect(() => matchAddress()).toThrow(/not deployed/);
  });
});

describe('sealLoadout', () => {
  it('creates the match, encrypts nine values under one proof, seals, then reveals and finalizes', async () => {
    const chain = fakeChain();
    // The rival seals while this client waits (the fourth read).
    chain.hooks.onRead = (m, n) => {
      if (n === 4 && !m.locked[1]) {
        m.players[1] = RIVAL;
        m.locked[1] = true;
        if (m.locked[0]) m.status = 'locked';
      }
    };
    const inst = fakeInstance();
    const steps: string[] = [];
    const out = await sealLoadout({ ...base(chain.api, inst), minStake: 0n, onStep: (s) => steps.push(s) });

    expect(out.status).toBe('revealed');
    // Nine loadout bytes, then the (unused) stake as a uint64, under one proof.
    expect(inst.added).toEqual([...VALUES.map(BigInt), 0n]);
    expect(inst.added64).toEqual([0n]);
    expect(inst.createEncryptedInput).toHaveBeenCalledWith('0x0000000000000000000000000000000000000001', ME);
    expect(chain.calls).toEqual(['create:0', 'submit:0:10', 'reveal', 'finalize:0xc1ea:0x9f00']);
    expect(steps).toEqual(['create', 'encrypt', 'submit', 'waiting', 'reveal', 'finalize', 'revealed']);
  });

  it('joins a match the rival already created and sealed', async () => {
    const chain = fakeChain({ status: 'open', players: [RIVAL, ZERO], locked: [true, false] });
    const inst = fakeInstance();
    await sealLoadout(base(chain.api, inst, 'B'));
    expect(chain.calls[0]).toBe('submit:1:10');
    expect(chain.m.status).toBe('revealed');
  });

  it('lets team A send the reveal; team B waits a few polls before taking over', async () => {
    const chain = fakeChain({ status: 'locked', players: [RIVAL, ME.toLowerCase()], locked: [true, true] });
    await sealLoadout(base(chain.api, fakeInstance(), 'B'));
    expect(chain.api.reveal).toHaveBeenCalledTimes(1);
    // FALLBACK_POLLS idle reads while locked, then its own reveal, then the finalize.
    expect((chain.api.read as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(FALLBACK_POLLS);
  });

  it('refuses a seat held by another address', async () => {
    const chain = fakeChain({ status: 'open', players: [RIVAL, ZERO], locked: [false, false] });
    await expect(sealLoadout(base(chain.api, fakeInstance(), 'A'))).rejects.toMatchObject({ code: 'seat_taken' });
    expect(chain.api.submit).not.toHaveBeenCalled();
  });

  it('stops on a forfeited match and when aborted', async () => {
    const forfeited = fakeChain({ status: 'forfeited', players: [ME.toLowerCase(), ZERO], locked: [true, false] });
    await expect(sealLoadout(base(forfeited.api, fakeInstance()))).rejects.toBeInstanceOf(SealError);

    const waiting = fakeChain({ status: 'open', players: [ME.toLowerCase(), ZERO], locked: [true, false] });
    const ctl = new AbortController();
    waiting.hooks.onRead = (_m, n) => {
      if (n === 3) ctl.abort();
    };
    await expect(sealLoadout({ ...base(waiting.api, fakeInstance()), signal: ctl.signal })).rejects.toMatchObject({ code: 'aborted' });
  });

  it('creates a staked match, approves the operator once, then seals the encrypted stake with the loadout', async () => {
    const chain = fakeChain();
    chain.hooks.onRead = (m, n) => {
      if (n === 3) {
        m.players[1] = RIVAL;
        m.locked[1] = true;
        m.status = 'locked';
      }
    };
    const inst = fakeInstance();
    const order: string[] = [];
    const approveStake = vi.fn(async () => void order.push('approve'));
    chain.api.submit = vi.fn(async (_k, side, enc) => {
      order.push(`submit:${enc.handles.length}`);
      chain.m.players[side] = ME.toLowerCase();
      chain.m.locked[side] = true;
    });
    const steps: string[] = [];
    await sealLoadout({ ...base(chain.api, inst), minStake: 10_000_000n, stake: 25_000_000n, approveStake, onStep: (s) => steps.push(s) });
    expect(chain.calls[0]).toBe('create:10000000');
    expect(order).toEqual(['approve', 'submit:10']);
    expect(inst.added64).toEqual([25_000_000n]);
    expect(steps.slice(0, 4)).toEqual(['create', 'approve', 'encrypt', 'submit']);
  });

  it('skips the approval on an unstaked match and returns once the match is already settled', async () => {
    const chain = fakeChain({ status: 'open', players: [ZERO, RIVAL], locked: [false, true], minStake: 0n });
    chain.hooks.onRead = (m, n) => {
      if (n === 2) m.status = 'settled';
    };
    const approveStake = vi.fn(async () => undefined);
    const out = await sealLoadout({ ...base(chain.api, fakeInstance()), approveStake });
    expect(approveStake).not.toHaveBeenCalled();
    expect(out.status).toBe('settled');
  });

  it('retries a finalize the relayer is not ready for', async () => {
    const chain = fakeChain({ status: 'revealing', players: [ME.toLowerCase(), RIVAL], locked: [true, true] });
    const inst = fakeInstance();
    inst.publicDecrypt.mockRejectedValueOnce(new Error('not ready'));
    await sealLoadout(base(chain.api, inst));
    expect(inst.publicDecrypt).toHaveBeenCalledTimes(2);
    expect(chain.m.status).toBe('revealed');
  });

  it('reads back at its own transactions’ blocks: a lagging node no longer stops the seal after the create', async () => {
    const chain = fakeChain({ players: [ZERO, RIVAL], locked: [false, true] });
    const floor = new BlockFloor();
    let block = 10;
    const behind: number[] = [];
    // The real api notes each receipt's block; this fake lands every transaction in the next block.
    const landed = <A extends unknown[]>(fn: (...a: A) => Promise<void>) =>
      vi.fn(async (...a: A) => {
        await fn(...a);
        floor.note({ blockNumber: ++block });
      });
    const real = chain.api;
    const api: SkirmMatchApi = {
      ...real,
      floor,
      create: landed(real.create),
      submit: landed(real.submit),
      reveal: landed(real.reveal),
      finalize: landed(real.finalize),
      read: vi.fn(async (key, tag?: number) => {
        // Unpinned reads come from a node that never saw the create: before, the flow stopped here
        // with "Could not create the match on chain."
        if (tag === undefined && behind.length === 0) return { ...(await real.read(key)), status: 'none' as const };
        // The first read pinned to each new block hits a node that has not got it yet.
        if (tag !== undefined && !behind.includes(tag)) {
          behind.push(tag);
          throw new Error('header not found');
        }
        return real.read(key);
      }),
    };
    chain.set('none');
    const out = await sealLoadout(base(api, fakeInstance()));
    expect(out.status).toBe('revealed');
    expect(chain.calls).toEqual(['create:10000000', 'submit:0:10', 'reveal', 'finalize:0xc1ea:0x9f00']);
    expect(behind).toEqual([11, 12, 13, 14]);
  });

  it('stops when the player rejects the create in the wallet', async () => {
    const chain = fakeChain();
    chain.api.create = vi.fn(async () => {
      throw Object.assign(new Error('user rejected action'), { code: 'ACTION_REJECTED' });
    });
    await expect(sealLoadout(base(chain.api, fakeInstance()))).rejects.toThrow('user rejected');
  });
});
