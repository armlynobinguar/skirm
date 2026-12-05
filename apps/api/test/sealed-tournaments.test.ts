// Sealed tournaments over the api (Zama SealedTournament), with the contract faked: created on
// chain, seats checked on chain, the seed drawn when full and the bracket started from it, and
// decided matches recorded back on chain.
import { evmLinkMessage, sealedBracket } from '@skirm/shared';
import { SealedTournamentOperator, sealedTournamentKey, type TournamentContract } from '@skirm/server';
import { Wallet } from 'ethers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness, type UserClient } from './helpers';

const CONTRACT = '0x00000000000000000000000000000000000a0c72';
const ZERO = '0x0000000000000000000000000000000000000000';

/** SealedTournament fake: one tournament per key, seats taken with `seat`, results recorded. */
class FakeTournaments {
  calls: unknown[][] = [];
  t = new Map<string, { size: number; status: number; fee: bigint; seats: string[]; seed: bigint; winners: Map<string, string> }>();
  seat(key: string, address: string) {
    this.t.get(key)!.seats.push(address.toLowerCase());
  }
  private tx(name: string, args: unknown[], effect: () => void) {
    this.calls.push([name, ...args]);
    effect();
    return Promise.resolve({ hash: `0x${name}`, wait: async () => undefined });
  }
  contract(): TournamentContract {
    const rec = (k: string) => this.t.get(k);
    return {
      getTournament: async (k) => {
        const r = rec(k);
        return { size: BigInt(r?.size ?? 0), entrants: BigInt(r?.seats.length ?? 0), status: BigInt(r?.status ?? 0), entryFee: r?.fee ?? 0n, regClosesAt: 0n, drawnAt: 0n, seed: r?.seed ?? 0n, champion: ZERO, runnerUp: ZERO };
      },
      entrantsOf: async (k) => rec(k)?.seats ?? [],
      entryOf: async (k, p) => ({ registered: !!rec(k)?.seats.includes(p.toLowerCase()), paid: (rec(k)?.status ?? 0) >= 3 }),
      winnerOf: async (k, r, s) => rec(k)?.winners.get(`${r}:${s}`) ?? ZERO,
      seedHandles: async () => ['0x' + 'a'.repeat(64), '0x' + 'b'.repeat(64)],
      createTournament: (k, size, fee, closes) =>
        this.tx('createTournament', [k, size, fee, closes], () => this.t.set(k, { size, status: 1, fee, seats: [], seed: 0n, winners: new Map() })),
      closeRegistration: (k) => this.tx('closeRegistration', [k], () => void (rec(k)!.status = 2)),
      finalizeSeed: (k, clear, proof) =>
        this.tx('finalizeSeed', [k, clear, proof], () => {
          rec(k)!.status = 3;
          rec(k)!.seed = 4242n;
        }),
      recordResult: (k, r, s, w) => this.tx('recordResult', [k, r, s, w], () => void rec(k)!.winners.set(`${r}:${s}`, w)),
      cancel: (k) => this.tx('cancel', [k], () => void (rec(k)!.status = 5)),
    };
  }
}

const relayer = async () => ({
  publicDecrypt: async () => ({ clearValues: {}, abiEncodedClearValues: '0xclear', decryptionProof: '0xproof' }),
});

let h: Harness;
let chain: FakeTournaments;
const wallets = new Map<string, Wallet>();

async function linked(handle: string): Promise<UserClient> {
  const u = await h.as(handle);
  const w = Wallet.createRandom();
  wallets.set(u.accountId, w as unknown as Wallet);
  const signature = await w.signMessage(evmLinkMessage(u.accountId, w.address));
  expect((await u.put('/zama/evm-link', { address: w.address, signature })).status).toBe(200);
  return u;
}
const addressOf = (u: UserClient) => wallets.get(u.accountId)!.address.toLowerCase();
const CUP = { name: 'Sealed Cup', size: 4, mapId: 'copper-hollow', sealed: true, entryFee: 25 };

beforeAll(async () => {
  chain = new FakeTournaments();
  h = await setup({ deps: { sealedTournaments: new SealedTournamentOperator(CONTRACT, chain.contract(), relayer) } });
});
afterAll(() => h.close());

describe('sealed tournaments', () => {
  it('creates on chain with the fee in base units, and refuses a credits pool', async () => {
    const host = await h.as('shost');
    expect((await host.post('/tournaments', { ...CUP, prizePool: 100 })).body.error.code).toBe('sealed_prize_pool');
    const made = await host.post('/tournaments', CUP);
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ sealed: true, entryFee: 25, status: 'open', chain: { contract: CONTRACT, key: sealedTournamentKey(made.body.id) } });
    const create = chain.calls.find((c) => c[0] === 'createTournament')!;
    expect(create.slice(1, 4)).toEqual([sealedTournamentKey(made.body.id), 4, 25_000_000n]);
  });

  it('seats only linked players who registered on chain, seeds when full and records results', async () => {
    const host = await h.as('shost2');
    const made = (await host.post('/tournaments', CUP)).body;
    const key = sealedTournamentKey(made.id);

    const loner = await h.as('sloner');
    expect((await loner.post(`/tournaments/${made.id}/join`)).body.error.code).toBe('evm_link_required');
    const players: UserClient[] = [];
    for (const n of ['sp1', 'sp2', 'sp3', 'sp4']) players.push(await linked(n));
    expect((await players[0]!.post(`/tournaments/${made.id}/join`)).body.error.code).toBe('not_registered');
    for (const p of players) chain.seat(key, addressOf(p));
    for (const p of players.slice(0, 3)) expect((await p.post(`/tournaments/${made.id}/join`)).body.status).toBe('open');
    expect((await players[0]!.post(`/tournaments/${made.id}/leave`)).body.error.code).toBe('sealed_seat');
    await players[3]!.post(`/tournaments/${made.id}/join`);

    // The last seat kicked the draw off in the background; /seed joins it and returns the bracket.
    const seeded = await players[0]!.post(`/tournaments/${made.id}/seed`);
    expect(seeded.status).toBe(200);
    expect(seeded.body).toMatchObject({ status: 'running', chainSeed: '4242', chainSeedTx: '0xfinalizeSeed' });
    expect(chain.calls.filter((c) => c[1] === key).map((c) => c[0])).toEqual(['createTournament', 'closeRegistration', 'finalizeSeed']);
    const bracket = sealedBracket('4242', players.map(addressOf));
    const byAddress = new Map(players.map((p) => [addressOf(p), p.accountId]));
    const m0 = seeded.body.matches.find((m: { round: number; slot: number }) => m.round === 1 && m.slot === 0);
    expect([m0.hostId, m0.guestId]).toEqual([byAddress.get(bracket[0]!), byAddress.get(bracket[1]!)]);

    // Decide the first match off chain; the next sync records it on chain with the winner's seat.
    const lobby = (await h.repos.lobbies.get(m0.lobbyId))!;
    await h.repos.lobbies.forfeit(lobby.id);
    await players[0]!.post(`/tournaments/${made.id}/seed`);
    const recorded = chain.calls.filter((c) => c[0] === 'recordResult' && c[1] === key);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.slice(2)).toEqual([1, 0, bracket[0]]); // nobody readied: the better seed (host) goes through
  });

  it('cancels on chain when the creator cancels before the start', async () => {
    const host = await h.as('shost3');
    const made = (await host.post('/tournaments', CUP)).body;
    expect((await host.post(`/tournaments/${made.id}/cancel`)).body.status).toBe('cancelled');
    // The cancel is sent in the background: /seed on a cancelled tournament waits for that run.
    await host.post(`/tournaments/${made.id}/seed`);
    expect(chain.calls.some((c) => c[0] === 'cancel' && c[1] === sealedTournamentKey(made.id))).toBe(true);
  });

  it('refuses /seed on an ordinary tournament', async () => {
    const host = await h.as('shost4');
    const made = (await host.post('/tournaments', { name: 'Plain', size: 4, mapId: 'copper-hollow' })).body;
    expect(made).toMatchObject({ sealed: false, chain: null });
    expect((await host.post(`/tournaments/${made.id}/seed`)).body.error.code).toBe('not_sealed');
  });
});

describe('sealed tournaments switched off', () => {
  it('answers 404 sealed_disabled', async () => {
    const off = await setup();
    try {
      const u = await off.as('nobody');
      const res = await u.post('/tournaments', CUP);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('sealed_disabled');
    } finally {
      await off.close();
    }
  });
});
