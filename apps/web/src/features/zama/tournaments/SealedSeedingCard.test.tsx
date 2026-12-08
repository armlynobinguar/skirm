// The sealed seeding card with the chain, wallet and relayer faked: the entry and join flow, the
// seed draw, "Bracket seeded on Sepolia" with the proof link, "Recompute bracket" (pass and fail),
// the finalists' prize reveal and the refund on a cancelled tournament.
import { sealedBracket } from '@skirm/shared';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TournamentDetail } from '@/lib/api/lobbyTypes';

const { CONTRACT, CREDITS, ME, m } = vi.hoisted(() => ({
  CONTRACT: '0x00000000000000000000000000000000000000cc',
  CREDITS: '0x00000000000000000000000000000000000000dd',
  ME: '0x1111111111111111111111111111111111111111',
  m: { connect: vi.fn(), approve: vi.fn(), revealPrize: vi.fn() },
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, rpcUrl: 'http://127.0.0.1:1', explorerUrl: 'https://sepolia.etherscan.io', contracts: { credits: CREDITS, tournament: CONTRACT } },
}));
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), connectEvmWallet: m.connect }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: vi.fn(async () => ({})) }));
vi.mock('@/features/zama/stakes/stakes', async (orig) => ({ ...(await orig<typeof import('@/features/zama/stakes/stakes')>()), approveOperator: m.approve }));
vi.mock('./sealedTournament', async (orig) => ({ ...(await orig<typeof import('./sealedTournament')>()), revealPrize: m.revealPrize }));

import { SealedSeedingCard } from './SealedSeedingCard';
import type { ChainEntry, ChainTournament, TournamentApi } from './sealedTournament';

const SEED = '123456789012345678';
const SEATS = ['0x' + 'a'.repeat(40), '0x' + 'b'.repeat(40), '0x' + 'c'.repeat(40), ME];
const ZERO = `0x${'0'.repeat(64)}` as const;
const TX = `0x${'f'.repeat(64)}`;

function chain(o: Partial<ChainTournament> = {}, bracket: string[] = sealedBracket(SEED, SEATS)) {
  const state = {
    t: { status: 'running', size: 4, entrants: 4, entryFee: 25_000_000n, seed: SEED, champion: null, runnerUp: null, ...o } as ChainTournament,
    entry: { registered: false, paid: false, refunded: false, prize: ZERO } as ChainEntry,
  };
  const api: TournamentApi = {
    get: vi.fn(async () => state.t),
    entrants: vi.fn(async () => SEATS),
    bracket: vi.fn(async () => bracket),
    entry: vi.fn(async () => state.entry),
    register: vi.fn(async () => {
      state.entry.registered = true;
      return '0xreg';
    }),
    refund: vi.fn(async () => '0xrefund'),
  };
  return { api, state };
}

const detail = (o: Partial<TournamentDetail> = {}): TournamentDetail => ({
  id: 'trn_01J0000000000000000000000A',
  name: 'Sealed Cup',
  creator: { id: 'acc_host', handle: 'host' },
  size: 4,
  entrants: 1,
  mapId: 'copper-hollow',
  difficulty: 'easy',
  talk: 'any',
  crewSize: 2,
  prizePool: 0,
  sealed: true,
  entryFee: 25,
  chainSeed: null,
  chainSeedTx: null,
  status: 'open',
  champion: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  startedAt: null,
  endedAt: null,
  rounds: 2,
  entries: [],
  matches: [],
  chain: { contract: CONTRACT, key: '0xkey' },
  ...o,
});

function client() {
  return {
    evmLink: vi.fn(async () => ({ address: null as string | null })),
    linkEvm: vi.fn(async (b: { address: string }) => ({ address: b.address })),
    joinTournament: vi.fn(async () => detail({ entrants: 2 })),
    seedTournament: vi.fn(async () => detail({ status: 'running', chainSeed: SEED })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.approve.mockResolvedValue(true);
  m.connect.mockResolvedValue({ address: ME, chainId: 11155111, eip1193: { request: vi.fn() }, provider: {}, signer: { signMessage: vi.fn(async () => '0xsig') } });
});

describe('SealedSeedingCard', () => {
  it('shows the entry and joins: link, approve, register on chain, then take the seat', async () => {
    const { api } = chain({ status: 'open', entrants: 1, seed: null });
    const c = client();
    const onDetail = vi.fn();
    render(<SealedSeedingCard t={detail()} client={c} accountId="acc_me" onDetail={onDetail} api={api} />);
    expect(screen.getByTestId('zama-tournament-entry')).toHaveTextContent('Entry: 25 cSKIRM');
    expect(screen.getByTestId('zama-tournament-waiting')).toHaveTextContent('once all 4 seats are taken (1/4)');
    await userEvent.click(await screen.findByTestId('zama-tournament-join'));
    await waitFor(() => expect(onDetail).toHaveBeenCalledWith(expect.objectContaining({ entrants: 2 })));
    expect(c.linkEvm).toHaveBeenCalledWith({ address: ME, signature: '0xsig' });
    expect(m.approve).toHaveBeenCalledWith(expect.anything(), CREDITS, ME, CONTRACT);
    expect(api.register).toHaveBeenCalledWith(detail().id);
    expect(c.joinTournament).toHaveBeenCalledWith(detail().id);
  });

  it('nudges the seed draw once the field is full', async () => {
    const { api } = chain({ status: 'open', seed: null });
    const c = client();
    const onDetail = vi.fn();
    render(<SealedSeedingCard t={detail({ entrants: 4 })} client={c} accountId="acc_me" onDetail={onDetail} api={api} />);
    expect(screen.getByTestId('zama-tournament-waiting')).toHaveTextContent('Every seat is taken');
    await userEvent.click(screen.getByTestId('zama-tournament-seed-btn'));
    await waitFor(() => expect(onDetail).toHaveBeenCalledWith(expect.objectContaining({ chainSeed: SEED })));
  });

  it('shows the seeded bracket with its proof link and recomputes it from the chain', async () => {
    const { api } = chain();
    const bracket = sealedBracket(SEED, SEATS);
    const ids = ['acc_a', 'acc_b', 'acc_c', 'acc_me'];
    const entries = SEATS.map((a, i) => ({ account: { id: ids[i]!, handle: `p${i}` }, seed: null, elo: null, place: null, prize: 0, evmAddress: a, paid: true }));
    const idOf = (a: string) => ids[SEATS.indexOf(a)]!;
    const matches = [0, 1].map((slot) => ({
      lobbyId: `lby_${slot}`,
      code: 'X',
      round: 1,
      slot,
      hostId: idOf(bracket[slot * 2]!),
      guestId: idOf(bracket[slot * 2 + 1]!),
      status: 'open' as const,
      matchId: null,
      winnerId: null,
    }));
    render(
      <SealedSeedingCard
        t={detail({ status: 'running', entrants: 4, chainSeed: SEED, chainSeedTx: TX, entries, matches })}
        client={client()}
        accountId="acc_me"
        onDetail={vi.fn()}
        api={api}
      />,
    );
    expect(screen.getByTestId('zama-tournament-seeded')).toHaveTextContent('Bracket seeded on Sepolia 🔒→✅');
    expect(screen.getByTestId('zama-tournament-seed')).toHaveAttribute('title', SEED);
    expect(screen.getByTestId('zama-tournament-proof')).toHaveAttribute('href', `https://sepolia.etherscan.io/tx/${TX}`);
    await userEvent.click(screen.getByTestId('zama-tournament-recompute'));
    expect(await screen.findByTestId('zama-tournament-check')).toHaveTextContent('✓ The bracket matches the seed, and the first round here matches the chain.');
  });

  it('flags a stored bracket that does not follow the seed', async () => {
    const good = sealedBracket(SEED, SEATS);
    const { api } = chain({}, [good[1]!, good[0]!, good[2]!, good[3]!]);
    render(<SealedSeedingCard t={detail({ status: 'running', entrants: 4, chainSeed: SEED })} client={client()} accountId={null} onDetail={vi.fn()} api={api} />);
    await userEvent.click(screen.getByTestId('zama-tournament-recompute'));
    expect(await screen.findByTestId('zama-tournament-check')).toHaveTextContent('differs from the seed at position 1, 2');
  });

  it('reveals a finalist’s prize, and refunds an entry on a cancelled tournament', async () => {
    m.revealPrize.mockResolvedValue(17_500_000n);
    const { api } = chain({ status: 'done' });
    const me = { account: { id: 'acc_me', handle: 'me' }, seed: 1, elo: 1200, place: 1, prize: 0, evmAddress: ME, paid: true };
    const { unmount } = render(
      <SealedSeedingCard t={detail({ status: 'done', entrants: 4, chainSeed: SEED, entries: [me] })} client={client()} accountId="acc_me" onDetail={vi.fn()} api={api} />,
    );
    await userEvent.click(screen.getByTestId('zama-tournament-prize-reveal'));
    expect(await screen.findByTestId('zama-tournament-prize')).toHaveTextContent('Your prize: 17.5 cSKIRM');
    unmount();

    const cancelled = chain({ status: 'cancelled', seed: null });
    render(<SealedSeedingCard t={detail({ status: 'cancelled', entries: [{ ...me, place: null }] })} client={client()} accountId="acc_me" onDetail={vi.fn()} api={cancelled.api} />);
    await userEvent.click(screen.getByTestId('zama-tournament-refund'));
    expect(await screen.findByTestId('zama-tournament-refunded')).toBeInTheDocument();
    expect(cancelled.api.refund).toHaveBeenCalledWith(detail().id, ME);
  });
});
