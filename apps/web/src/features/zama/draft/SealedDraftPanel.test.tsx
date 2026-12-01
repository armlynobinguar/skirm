// The sealed-draft panel inside the real draft screen, with the wallet, relayer and chain mocked; and
// the draft screen's own sealed mode for a crew banning off chain.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRealtime } from '@/test/fakeRealtime';
import { meFixture } from '@/test/fixtures';
import { renderWithProviders } from '@/test/render';
import type { V2DraftBan, V2DraftSkill, V2SealedDraftInfo } from '@/lib/realtime/protocol';

const { DRAFT, USER, cfg, m } = vi.hoisted(() => ({
  DRAFT: '0x00000000000000000000000000000000000000dd',
  USER: '0x1111111111111111111111111111111111111111',
  cfg: { enabled: true, draft: '0x00000000000000000000000000000000000000dd' as string | null },
  m: { connect: vi.fn(), getFhevmInstance: vi.fn(async () => ({})), sealDraftPicks: vi.fn() },
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: {
    get enabled() {
      return cfg.enabled;
    },
    chainId: 11155111,
    rpcUrl: '',
    explorerUrl: 'https://sepolia.etherscan.io',
    contracts: {
      credits: null,
      match: null,
      get draft() {
        return cfg.draft;
      },
    },
  },
}));
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), connectEvmWallet: m.connect }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: m.getFhevmInstance }));
vi.mock('./sealedDraft', async (orig) => ({ ...(await orig<typeof import('./sealedDraft')>()), sealDraftPicks: m.sealDraftPicks }));

import { V2MatchScreen } from '@/features/v2/V2MatchScreen';
import type { ChainDraft, DraftOptions, DraftResult } from './sealedDraft';

const POOL: V2DraftSkill[] = [
  { skillId: 'skl_rush', name: 'Drop Rush', agents: 2 },
  { skillId: 'skl_dig', name: 'Wall Opener', agents: 1 },
];

function setup(opts: { practice?: boolean; team?: 'A' | 'B' } = {}) {
  const rt = new FakeRealtime();
  renderWithProviders(<V2MatchScreen matchId="mat_sd" />, {
    realtime: rt,
    handle: 'ada',
    path: '/matches/mat_sd',
    search: '',
    api: { me: async () => meFixture() },
  });
  const team = opts.team ?? 'A';
  act(() => {
    rt.emit({ type: 'v2_found', matchId: 'mat_sd', team, mapId: 'copper-hollow', ranked: false, acceptMs: 10_000, draft: true, ...(opts.practice ? { practice: true } : {}) });
  });
  const draft = (turn: 'A' | 'B' | null, bans: V2DraftBan[] = [], sealed?: V2SealedDraftInfo, stepMs = 15_000) =>
    act(() => rt.emit({ type: 'v2_draft', matchId: 'mat_sd', turn, step: bans.length, steps: 2, stepMs, pool: POOL, bans, ...(sealed ? { sealed } : {}) }));
  return { rt, draft };
}

const chain = (picked: [boolean, boolean], status: ChainDraft['status'] = 'open'): ChainDraft => ({
  status,
  players: [USER, picked[1] ? '0x2222222222222222222222222222222222222222' : `0x${'0'.repeat(40)}`],
  picked,
  poolSizes: [2, 3],
  picks: 1,
  deadline: 0,
});

const sealedInfo = (teams: ('A' | 'B')[], inTeams: ('A' | 'B')[] = []): V2SealedDraftInfo => ({ teams, poolSizes: [2, 3], picks: 1, in: inTeams });

beforeEach(() => {
  vi.clearAllMocks();
  cfg.enabled = true;
  cfg.draft = DRAFT;
  m.connect.mockResolvedValue({ address: USER, chainId: 11155111, eip1193: { request: vi.fn() }, provider: {}, signer: {} });
});

describe('sealed draft panel', () => {
  it('is not offered with the flag off, nor in practice', () => {
    cfg.enabled = false;
    const { draft } = setup();
    draft('A');
    expect(screen.getByTestId('v2-draft')).toBeInTheDocument();
    expect(screen.queryByTestId('zama-draft')).not.toBeInTheDocument();
  });

  it('is not offered against the practice bot', () => {
    const { draft } = setup({ practice: true });
    draft('A');
    expect(screen.queryByTestId('zama-draft')).not.toBeInTheDocument();
  });

  it('says SealedDraft is not deployed when no address is configured', async () => {
    cfg.draft = null;
    const { draft } = setup();
    draft('A');
    expect(await screen.findByTestId('zama-draft')).toHaveTextContent('not deployed yet');
    expect(screen.queryByTestId('zama-draft-start')).not.toBeInTheDocument();
  });

  it('is gone once a ban has landed in a draft taken in turns', async () => {
    const { draft } = setup();
    draft('B', [{ team: 'A', step: 0, skillId: 'skl_rush', name: 'Drop Rush' }]);
    await waitFor(() => expect(screen.getByTestId('v2-draft-status')).toHaveTextContent('The rival is banning'));
    expect(screen.queryByTestId('zama-draft')).not.toBeInTheDocument();
  });

  it('encrypts the picked ban, shows the rival only as picked, then reveals both with a proof link', async () => {
    let finish!: () => void;
    m.sealDraftPicks.mockImplementation(async (o: DraftOptions): Promise<DraftResult> => {
      o.onStep?.('waiting', chain([true, false]));
      await new Promise<void>((r) => (finish = r));
      o.onStep?.('revealed', chain([true, true], 'revealed'));
      return { draft: chain([true, true], 'revealed'), revealed: [[2, 0, 0], [1, 0, 0]], finalizeTx: '0xf1a1' };
    });
    const { rt, draft } = setup();
    draft('A');
    const panel = await screen.findByTestId('zama-draft');
    expect(panel).toHaveTextContent('Sealed draft 🔒');
    await userEvent.selectOptions(within(panel).getByTestId('zama-draft-choice'), 'skl_dig');
    await userEvent.click(within(panel).getByTestId('zama-draft-start'));

    // The server is asked to make the draft simultaneous; nothing goes on chain until it does.
    await waitFor(() => expect(rt.sentOf('v2_draft_seal')).toEqual([{ type: 'v2_draft_seal', matchId: 'mat_sd', address: USER }]));
    expect(m.sealDraftPicks).not.toHaveBeenCalled();
    expect(rt.sentOf('v2_ban')).toEqual([]);

    draft(null, [], sealedInfo(['A']), 180_000);
    await waitFor(() => expect(m.sealDraftPicks).toHaveBeenCalled());
    const opts = m.sealDraftPicks.mock.calls[0]![0] as DraftOptions;
    // Wall Opener is the 2nd skill of the pool: index 2, padded with passes; pool sizes from the server.
    expect(opts).toMatchObject({ matchId: 'mat_sd', team: 'A', user: USER, contract: DRAFT, values: [2, 0, 0], poolSizes: [2, 3], picks: 1 });

    expect(await screen.findByTestId('zama-draft-you')).toHaveTextContent('picked 🔒');
    expect(screen.getByTestId('zama-draft-rival')).toHaveTextContent('Rival has not picked yet');
    expect(screen.getByTestId('v2-draft-status')).toHaveTextContent('your ban is on chain');
    expect(screen.getByRole('timer', { name: 'Seconds left in the sealed draft' })).toHaveTextContent(/1[78]\d/);
    // The rival is in (the server holds its ban): only that it picked shows, never what.
    draft(null, [], sealedInfo(['A'], ['B']), 170_000);
    expect(screen.getByTestId('zama-draft-rival')).toHaveTextContent('Rival has picked 🔒');
    expect(screen.getByTestId('zama-draft')).not.toHaveTextContent('Drop Rush banned');

    await act(async () => finish());
    expect(await screen.findByTestId('zama-draft-proof')).toHaveAttribute('href', 'https://sepolia.etherscan.io/tx/0xf1a1');
    expect(screen.getByTestId('zama-draft-proof')).toHaveTextContent('✓ revealed on Sepolia');
    expect(rt.sentOf('v2_draft_revealed')).toEqual([{ type: 'v2_draft_revealed', matchId: 'mat_sd' }]);

    // Both bans land together, flagged sealed, with the proof link on the ban list.
    draft(null, [
      { team: 'A', step: 0, skillId: 'skl_dig', name: 'Wall Opener', sealed: true },
      { team: 'B', step: 1, skillId: 'skl_seal', name: 'Seal Tunnel', sealed: true },
    ], sealedInfo(['A'], ['A', 'B']), 0);
    const bans = screen.getByTestId('v2-bans');
    expect(bans).toHaveTextContent('banned Wall Opener · 🔒 sealed');
    expect(within(bans).getByTestId('zama-draft-proof-link')).toHaveAttribute('href', 'https://sepolia.etherscan.io/tx/0xf1a1');
  });

  it('says so when the server does not open a sealed draft', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { rt, draft } = setup();
      draft('A');
      await userEvent.click(await screen.findByTestId('zama-draft-start'));
      await waitFor(() => expect(rt.sentOf('v2_draft_seal')).toHaveLength(1));
      await act(async () => {
        vi.advanceTimersByTime(11_000);
      });
      expect(await screen.findByRole('alert')).toHaveTextContent('did not open a sealed draft');
      expect(m.sealDraftPicks).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('sealed draft, banning off chain', () => {
  it('lets a crew without a wallet ban once, any time in the window, and shows no turn', async () => {
    cfg.enabled = false;
    const { rt, draft } = setup({ team: 'B' });
    // The rival (A) sealed on chain: the draft is simultaneous for B too.
    draft(null, [], sealedInfo(['A']), 180_000);
    expect(screen.getByTestId('v2-draft-status')).toHaveTextContent('Sealed draft · ban now');
    expect(screen.getByTestId('v2-draft')).toHaveTextContent('both crews ban at once');
    await userEvent.click(screen.getByTestId('v2-ban-skl_rush'));
    expect(rt.sentOf('v2_ban')).toEqual([{ type: 'v2_ban', matchId: 'mat_sd', skillId: 'skl_rush' }]);
    expect(screen.getByTestId('v2-draft-status')).toHaveTextContent('Ban in · waiting for the rival');
    expect(screen.getByTestId('v2-ban-skl_dig')).toBeDisabled();
  });
});
