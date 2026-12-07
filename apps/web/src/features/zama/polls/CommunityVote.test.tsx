// The Exchange's "Community vote 🔒" with the chain, wallet and relayer faked: only a count and
// "sealed until" while open (never a tally), a choice encrypted before it is sent, the caller's own
// ballot revealed on request, and the result bars with the proof link once finalized.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { m } = vi.hoisted(() => ({ m: { connect: vi.fn(), encrypt: vi.fn(), reveal: vi.fn(), closeAndFinalize: vi.fn() } }));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, rpcUrl: 'http://127.0.0.1:1', explorerUrl: 'https://sepolia.etherscan.io', contracts: { credits: null, match: null, fog: null, auction: null, polls: null } },
}));
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), connectEvmWallet: m.connect, restoreEvmWallet: vi.fn(async () => null) }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: vi.fn(async () => ({})) }));
vi.mock('./polls', async (orig) => ({ ...(await orig<typeof import('./polls')>()), encryptChoice: m.encrypt, revealMyVote: m.reveal, closeAndFinalize: m.closeAndFinalize }));

import { CommunityVote } from './CommunityVote';
import { weeklyPollKeys, type ChainPoll, type PollsApi } from './polls';

const ME = '0x1111111111111111111111111111111111111111';
const CONTRACT = '0x00000000000000000000000000000000000000b7';
const H = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as `0x${string}`;
const NOW = Date.parse('2026-12-01T10:00:00Z');
const END = Date.parse('2026-12-07T00:00:00Z') / 1000;
const KEYS = weeklyPollKeys(NOW);
const LABELS = ['Gap Sealer', 'Flank Watch', 'Drop Runner'];

function fakeApi(polls: Record<string, Partial<ChainPoll>>, ballot: `0x${string}` = H(0)) {
  const state = {
    polls: Object.fromEntries(
      Object.entries(polls).map(([k, p]) => [k, { status: 'open', endTime: END, allowlistOnly: false, voters: 4, title: 'Skill of the week', labels: LABELS, results: [], ...p } as ChainPoll]),
    ) as Record<string, ChainPoll>,
    ballot,
  };
  const none: ChainPoll = { status: 'none', endTime: 0, allowlistOnly: false, voters: 0, title: '', labels: [], results: [] };
  const api: PollsApi = {
    get: vi.fn(async (id) => state.polls[id] ?? none),
    ballotOf: vi.fn(async () => state.ballot),
    isEligible: vi.fn(async () => true),
    tallyHandles: vi.fn(async () => [H(1), H(2), H(3)]),
    finalizeTx: vi.fn(async () => H(0xf1)),
    vote: vi.fn(async (id) => {
      state.ballot = H(0xba);
      state.polls[id] = { ...state.polls[id]!, voters: state.polls[id]!.voters + 1 };
      return H(0x707e);
    }),
    close: vi.fn(),
    finalize: vi.fn(),
  };
  return { state, api };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.connect.mockResolvedValue({ address: ME, chainId: 11155111, eip1193: { request: vi.fn() }, provider: {}, signer: {} });
  m.encrypt.mockResolvedValue({ handle: H(0xe), inputProof: '0x9f' });
});

describe('CommunityVote', () => {
  it('shows only the count and "sealed until" while open, encrypts the choice, and reveals only the caller’s ballot', async () => {
    const { api } = fakeApi({ [KEYS.current.id]: {} });
    render(<CommunityVote api={api} contract={CONTRACT} address={ME} now={() => NOW} />);
    expect(await screen.findByTestId('zama-vote-count')).toHaveTextContent('4 sealed votes');
    expect(screen.getByTestId('zama-vote-sealed')).toHaveTextContent('Tallies sealed until');
    expect(screen.queryByTestId('zama-vote-results')).not.toBeInTheDocument();
    expect(screen.queryByTestId('zama-vote-reveal')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('zama-vote-option-1'));
    await userEvent.click(screen.getByTestId('zama-vote-submit'));
    await waitFor(() => expect(api.vote).toHaveBeenCalled());
    expect(m.encrypt).toHaveBeenCalledWith({}, CONTRACT, ME, 1);
    expect(api.vote).toHaveBeenCalledWith(KEYS.current.id, { handle: H(0xe), inputProof: '0x9f' });
    expect(await screen.findByTestId('zama-vote-count')).toHaveTextContent('5 sealed votes');
    expect(screen.getByTestId('zama-vote-submit')).toHaveTextContent('Change my vote 🔒');
  });

  it('reveals a ballot cast earlier on request', async () => {
    const { api } = fakeApi({ [KEYS.current.id]: {} }, H(0xba));
    m.reveal.mockResolvedValue(2);
    render(<CommunityVote api={api} contract={CONTRACT} address={ME} now={() => NOW} />);
    await userEvent.click(await screen.findByTestId('zama-vote-reveal'));
    expect(await screen.findByTestId('zama-vote-mine')).toHaveTextContent('You voted Drop Runner');
    expect(m.reveal).toHaveBeenCalledWith({}, {}, CONTRACT, H(0xba));
  });

  it('shows last week’s result bars with the proof link until this week opens', async () => {
    const { api } = fakeApi({ [KEYS.previous.id]: { status: 'finalized', endTime: END - 7 * 86_400, voters: 4, results: [1, 3, 0] } });
    render(<CommunityVote api={api} contract={CONTRACT} address={null} now={() => NOW} />);
    const results = await screen.findByTestId('zama-vote-results');
    expect(screen.getByTestId('zama-community-vote')).toHaveTextContent('last week');
    expect(results).toHaveTextContent('Gap Sealer1 · 25%');
    expect(results).toHaveTextContent('★ Flank Watch3 · 75%');
    expect(await screen.findByTestId('zama-vote-results-proof')).toHaveAttribute('href', `https://sepolia.etherscan.io/tx/${H(0xf1)}`);
    expect(api.finalizeTx).toHaveBeenCalledWith(KEYS.previous.id);
  });

  it('lets anyone publish the totals once the week has ended', async () => {
    const { api, state } = fakeApi({ [KEYS.current.id]: { endTime: NOW / 1000 - 1 } });
    m.closeAndFinalize.mockImplementation(async () => {
      state.polls[KEYS.current.id] = { ...state.polls[KEYS.current.id]!, status: 'finalized', results: [0, 1, 3] };
      return state.polls[KEYS.current.id];
    });
    render(<CommunityVote api={api} contract={CONTRACT} address={null} now={() => NOW} />);
    expect(await screen.findByTestId('zama-vote-ending')).toHaveTextContent('Voting ended');
    expect(screen.queryByTestId('zama-vote-submit')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('zama-vote-publish'));
    expect(m.closeAndFinalize).toHaveBeenCalledWith(api, {}, KEYS.current.id);
    expect(await screen.findByTestId('zama-vote-results')).toHaveTextContent('★ Drop Runner3 · 75%');
  });

  it('renders nothing when there is no poll', async () => {
    const { api } = fakeApi({});
    const { container } = render(<CommunityVote api={api} contract={CONTRACT} address={null} now={() => NOW} />);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
