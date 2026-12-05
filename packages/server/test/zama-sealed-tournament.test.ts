import { sealedBracket } from '@skirm/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  SealedTournamentOperator,
  SealedTournamentSync,
  createSealedTournamentOperator,
  parseTournamentState,
  sealedTournamentKey,
  syncSealedTournament,
  tournamentAddress,
  type SealedTournamentStore,
  type TournamentContract,
} from '../src/zama/sealed-tournament';
import { sealedMatchKey } from '../src/zama/sealed-match';

const ADDR = '0x00000000000000000000000000000000000000ee';
const ZERO = '0x0000000000000000000000000000000000000000';
const SEED_HANDLE = '0x' + 'a'.repeat(64);
const MASK_HANDLE = '0x' + 'b'.repeat(64);
const seat = (i: number) => `0x${(i + 1).toString(16).padStart(40, '0')}`;
const SEATS = [0, 1, 2, 3].map(seat);
const TID = 'trn_01J0000000000000000000000A';

/** A SealedTournament fake: a tiny state machine that records every transaction. */
function fakeChain(opts: { status?: number; entrants?: number; seed?: bigint; paidMask?: number } = {}) {
  const calls: unknown[][] = [];
  const st = { status: opts.status ?? 1, entrants: opts.entrants ?? 4, seed: 0n };
  const seed = opts.seed ?? 77n;
  const paidMask = opts.paidMask ?? 0b1111;
  const winners = new Map<string, string>();
  let pending = 0;
  const tx = (name: string, args: unknown[], effect: () => void = () => {}) => {
    calls.push([name, ...args]);
    const n = ++pending;
    effect();
    return Promise.resolve({
      hash: `0x${name}`,
      wait: async () => {
        // A tx is mined before the next one is sent (the operator serializes its nonce use).
        expect(pending).toBe(n);
      },
    });
  };
  const contract: TournamentContract = {
    async getTournament() {
      return { size: 4n, entrants: BigInt(st.entrants), status: BigInt(st.status), entryFee: 25_000_000n, regClosesAt: 9n, drawnAt: 5n, seed: st.seed, champion: ZERO, runnerUp: ZERO };
    },
    entrantsOf: async () => SEATS.map((a) => a.toUpperCase().replace('0X', '0x')),
    entryOf: async (_k, p) => ({ registered: SEATS.includes(p.toLowerCase()), paid: st.status >= 3 && ((paidMask >> SEATS.indexOf(p.toLowerCase())) & 1) === 1 }),
    winnerOf: async (_k, r, s) => winners.get(`${r}:${s}`) ?? ZERO,
    seedHandles: async () => [SEED_HANDLE, MASK_HANDLE],
    createTournament: (k, size, fee, closes) => tx('createTournament', [k, size, fee, closes]),
    closeRegistration: (k) => tx('closeRegistration', [k], () => void (st.status = 2)),
    finalizeSeed: (k, clear, proof) =>
      tx('finalizeSeed', [k, clear, proof], () => {
        st.status = 3;
        st.seed = seed;
      }),
    recordResult: (k, r, s, w) => tx('recordResult', [k, r, s, w], () => void winners.set(`${r}:${s}`, w)),
    cancel: (k) => tx('cancel', [k], () => void (st.status = 5)),
  };
  return { contract, calls, st, winners };
}

const relayer = (decrypts: string[][] = []) => async () => ({
  async publicDecrypt(handles: string[]) {
    decrypts.push(handles);
    return { clearValues: {}, abiEncodedClearValues: '0xclear', decryptionProof: '0xproof' };
  },
});

/** An in-memory tournament: seats by address, the matches the api would have made. */
function fakeStore(status: string, matches: { round: number; slot: number; status: string; winnerId: string | null }[] = []) {
  const entries = SEATS.map((a, i) => ({ account: { id: `acc_${i}` }, evmAddress: a }));
  const d = { sealed: true, size: 4, status, entrants: 4, entries, matches };
  const startSealed = vi.fn(async () => {
    d.status = 'running';
  });
  const store: SealedTournamentStore = { detail: async () => d, startSealed };
  return { store, d, startSealed };
}

describe('sealed tournament operator', () => {
  it('keys tournaments like matches and parses the public record', () => {
    expect(sealedTournamentKey(TID)).toBe(sealedMatchKey(TID));
    const s = parseTournamentState({ size: 8n, entrants: 3n, status: 1n, entryFee: 5n, regClosesAt: 10n, drawnAt: 0n, seed: 0n, champion: ZERO, runnerUp: ZERO });
    expect(s).toMatchObject({ status: 'open', size: 8, entrants: 3, entryFee: 5n, seed: null, champion: null });
    expect(parseTournamentState({ size: 4n, entrants: 4n, status: 3n, entryFee: 0n, regClosesAt: 1n, drawnAt: 1n, seed: 2n ** 63n, champion: ZERO, runnerUp: ZERO }).seed).toBe(
      (2n ** 63n).toString(),
    );
  });

  it('creates with the fee in base units and the close time in seconds', async () => {
    const { contract, calls } = fakeChain();
    const op = new SealedTournamentOperator(ADDR, contract, relayer());
    await op.create(TID, 4, 25, 1_700_000_000_500);
    expect(calls).toEqual([['createTournament', sealedTournamentKey(TID), 4, 25_000_000n, 1_700_000_000n]]);
    expect(await op.registered(TID, SEATS[1]!)).toBe(true);
    expect(await op.registered(TID, seat(9))).toBe(false);
  });

  it('closes, decrypts the seed and paid mask together and finalizes with the KMS proof', async () => {
    const { contract, calls } = fakeChain({ paidMask: 0b1011 });
    const decrypts: string[][] = [];
    const op = new SealedTournamentOperator(ADDR, contract, relayer(decrypts));
    const draw = await op.drawSeed(TID);
    expect(calls.map((c) => c[0])).toEqual(['closeRegistration', 'finalizeSeed']);
    expect(calls[1]).toEqual(['finalizeSeed', sealedTournamentKey(TID), '0xclear', '0xproof']);
    expect(decrypts).toEqual([[SEED_HANDLE, MASK_HANDLE]]);
    expect(draw).toEqual({ seed: '77', seedTx: '0xfinalizeSeed', entrants: SEATS, paid: [SEATS[0], SEATS[1], SEATS[3]] });
  });

  it('skips the steps already done, and refuses an unfilled field', async () => {
    const seeding = fakeChain({ status: 2 });
    await new SealedTournamentOperator(ADDR, seeding.contract, relayer()).drawSeed(TID);
    expect(seeding.calls.map((c) => c[0])).toEqual(['finalizeSeed']);
    const running = fakeChain({ status: 3 });
    running.st.seed = 9n;
    expect((await new SealedTournamentOperator(ADDR, running.contract, relayer()).drawSeed(TID)).seedTx).toBeNull();
    expect(running.calls).toEqual([]);
    const short = fakeChain({ entrants: 3 });
    await expect(new SealedTournamentOperator(ADDR, short.contract, relayer()).drawSeed(TID)).rejects.toThrow(/not full/);
  });
});

describe('syncSealedTournament', () => {
  it('seeds a full field and starts the bracket from the chain draw', async () => {
    const { contract } = fakeChain();
    const op = new SealedTournamentOperator(ADDR, contract, relayer());
    const { store, startSealed } = fakeStore('open');
    const r = await syncSealedTournament(op, store, TID);
    expect(r).toEqual({ seeded: true, recorded: [], cancelled: false });
    expect(startSealed).toHaveBeenCalledWith(TID, { seed: '77', seedTx: '0xfinalizeSeed', entrants: SEATS, paid: SEATS });
    // The api builds the same bracket the contract does.
    expect(sealedBracket('77', SEATS)).toHaveLength(4);
  });

  it('records each decided match once, in round order, with the winner’s seat address', async () => {
    const { contract, calls, winners } = fakeChain({ status: 3 });
    winners.set('1:0', SEATS[0]!);
    const op = new SealedTournamentOperator(ADDR, contract, relayer());
    const { store } = fakeStore('running', [
      { round: 2, slot: 0, status: 'done', winnerId: 'acc_3' },
      { round: 1, slot: 1, status: 'done', winnerId: 'acc_3' },
      { round: 1, slot: 0, status: 'done', winnerId: 'acc_0' },
    ]);
    const r = await syncSealedTournament(op, store, TID);
    expect(r.recorded).toEqual(['1:1', '2:0']);
    expect(calls).toEqual([
      ['recordResult', sealedTournamentKey(TID), 1, 1, SEATS[3]],
      ['recordResult', sealedTournamentKey(TID), 2, 0, SEATS[3]],
    ]);
    expect((await syncSealedTournament(op, store, TID)).recorded).toEqual([]);
  });

  it('cancels on chain what was cancelled off chain, and leaves unsealed or unknown tournaments alone', async () => {
    const { contract, calls } = fakeChain({ entrants: 2 });
    const op = new SealedTournamentOperator(ADDR, contract, relayer());
    expect((await syncSealedTournament(op, fakeStore('cancelled').store, TID)).cancelled).toBe(true);
    expect(calls.map((c) => c[0])).toEqual(['cancel']);
    expect((await syncSealedTournament(op, fakeStore('cancelled').store, TID)).cancelled).toBe(false);
    const plain = { detail: async () => ({ ...fakeStore('open').d, sealed: false }), startSealed: vi.fn() };
    expect(await syncSealedTournament(op, plain, TID)).toEqual({ seeded: false, recorded: [], cancelled: false });
  });

  it('runs one sync per tournament at a time, spaced out, and logs failures', async () => {
    const { contract } = fakeChain({ status: 3 });
    const op = new SealedTournamentOperator(ADDR, contract, relayer());
    let now = 0;
    const warn = vi.fn();
    const broken: SealedTournamentStore = { detail: async () => Promise.reject(new Error('db down')), startSealed: vi.fn() };
    const sync = new SealedTournamentSync(op, broken, { warn }, 1000, () => now);
    const [a, b] = [sync.kick(TID), sync.kick(TID)];
    expect(a).toBe(b);
    expect(await a).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('db down'));
    expect(await sync.kick(TID)).toBeNull(); // too soon: not run
    expect(warn).toHaveBeenCalledTimes(1);
    now = 2000;
    await sync.kick(TID);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('createSealedTournamentOperator', () => {
  it('is off without ZAMA_ENABLED, without an address, or without a key (never logging it)', () => {
    const warn = vi.fn();
    expect(createSealedTournamentOperator({ ZAMA_TOURNAMENT_ADDRESS: ADDR }, { warn })).toBeNull();
    expect(tournamentAddress({})).toBeNull(); // not deployed yet
    expect(createSealedTournamentOperator({ ZAMA_ENABLED: '1' }, { warn })).toBeNull();
    expect(createSealedTournamentOperator({ ZAMA_ENABLED: '1', ZAMA_TOURNAMENT_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: 'nope' }, { warn })).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not a 32-byte hex key'));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('nope');
    const op = createSealedTournamentOperator({ ZAMA_ENABLED: '1', ZAMA_TOURNAMENT_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: '0x' + '1'.repeat(64) }, { warn });
    expect(op?.address).toBe(ADDR);
  });
});
