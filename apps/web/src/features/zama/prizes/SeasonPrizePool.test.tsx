// The Leaderboards' "Prize pool 🔒 cSKIRM" card with the chain, wallet and relayer faked: never an
// amount for the pool (a count and the public split), "Add to the pool" encrypts before it sends, and a
// winner's "Your prize 🔒 · Reveal" decrypts only that wallet's own prize.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { CREDITS, m } = vi.hoisted(() => ({
  CREDITS: '0x00000000000000000000000000000000000000c5',
  m: { connect: vi.fn(), encrypt: vi.fn(), approve: vi.fn(), decrypt: vi.fn() },
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, rpcUrl: 'http://127.0.0.1:1', explorerUrl: 'https://sepolia.etherscan.io', contracts: { credits: CREDITS, match: null, fog: null, auction: null, prizes: null } },
}));
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), connectEvmWallet: m.connect, restoreEvmWallet: vi.fn(async () => null) }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: vi.fn(async () => ({})) }));
vi.mock('@/lib/zama/fhe', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/fhe')>()), encryptU64: m.encrypt, userDecryptUint: m.decrypt }));
vi.mock('@/features/zama/stakes/stakes', async (orig) => ({ ...(await orig<typeof import('@/features/zama/stakes/stakes')>()), approveOperator: m.approve }));

import { splitLabel, type ChainPrizeSeason, type PrizesApi } from './prizes';
import { SeasonPrizePool } from './SeasonPrizePool';

const ME = '0x1111111111111111111111111111111111111111';
const CONTRACT = '0x00000000000000000000000000000000000000a7';
const H = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as `0x${string}`;

function fakeApi(season: Partial<ChainPrizeSeason> = {}, prizes: Record<number, `0x${string}`> = {}) {
  const state = { season: { paid: false, contributions: 2, winners: 0, ...season } as ChainPrizeSeason };
  const api: PrizesApi = {
    season: vi.fn(async () => state.season),
    prizeOf: vi.fn(async (n: number) => prizes[n] ?? H(0)),
    contributionOf: vi.fn(async () => H(0)),
    fund: vi.fn(async () => {
      state.season = { ...state.season, contributions: state.season.contributions + 1 };
      return H(0xf00d);
    }),
  };
  return { state, api };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.connect.mockResolvedValue({ address: ME, chainId: 11155111, eip1193: { request: vi.fn() }, provider: {}, signer: {} });
  m.encrypt.mockResolvedValue({ handle: H(0xe), inputProof: '0x9f' });
  m.approve.mockResolvedValue(true);
});

describe('SeasonPrizePool', () => {
  it('shows the pool sealed (a count and the split, never an amount) and adds an encrypted contribution', async () => {
    const { api } = fakeApi();
    render(<SeasonPrizePool season={4} api={api} contract={CONTRACT} address={ME} />);
    expect(await screen.findByTestId('zama-prizes-count')).toHaveTextContent('2 sealed contributions');
    const card = screen.getByTestId('zama-season-prizes');
    expect(card).toHaveTextContent('Prize pool');
    expect(card).toHaveTextContent('🔒 cSKIRM');
    expect(card).toHaveTextContent('30 / 20 / 15 / 5 ×7 %');
    expect(screen.queryByTestId('zama-prizes-reveal')).not.toBeInTheDocument();

    await userEvent.type(screen.getByTestId('zama-prizes-amount'), '12.5');
    await userEvent.click(screen.getByTestId('zama-prizes-fund'));
    await waitFor(() => expect(api.fund).toHaveBeenCalled());
    expect(m.approve).toHaveBeenCalledWith({}, CREDITS, ME, CONTRACT);
    expect(m.encrypt).toHaveBeenCalledWith({}, CONTRACT, ME, 12_500_000n);
    expect(api.fund).toHaveBeenCalledWith(4, { handle: H(0xe), inputProof: '0x9f' });
    expect(await screen.findByTestId('zama-prizes-count')).toHaveTextContent('3 sealed contributions');
    expect(screen.getByRole('link', { name: /Transaction/ })).toHaveAttribute('href', `https://sepolia.etherscan.io/tx/${H(0xf00d)}`);
  });

  it('lets last season’s winner reveal its own prize, decrypted for this wallet only', async () => {
    const { api } = fakeApi({}, { 3: H(0x77) });
    m.decrypt.mockResolvedValue(150_000_000n);
    render(<SeasonPrizePool season={4} api={api} contract={CONTRACT} address={ME} />);
    await userEvent.click(await screen.findByTestId('zama-prizes-reveal'));
    expect(await screen.findByTestId('zama-prizes-mine')).toHaveTextContent('Your Season 3 prize: 150 cSKIRM');
    expect(m.decrypt).toHaveBeenCalledWith({}, {}, { handle: H(0x77), contractAddress: CONTRACT });
    expect(api.prizeOf).toHaveBeenCalledWith(4, ME);
    expect(api.prizeOf).toHaveBeenCalledWith(3, ME);
  });

  it('takes no contributions once the season is paid', async () => {
    const { api } = fakeApi({ paid: true, winners: 1 });
    render(<SeasonPrizePool season={2} api={api} contract={CONTRACT} address={null} />);
    expect(await screen.findByTestId('zama-prizes-paid')).toHaveTextContent('Season 2 is paid out · 1 winner');
    expect(screen.queryByTestId('zama-prizes-fund')).not.toBeInTheDocument();
    expect(api.prizeOf).not.toHaveBeenCalled();
  });
});

describe('splitLabel', () => {
  it('groups repeated places', () => {
    expect(splitLabel()).toBe('30 / 20 / 15 / 5 ×7 %');
    expect(splitLabel([5000, 3000, 2000])).toBe('50 / 30 / 20 %');
    expect(splitLabel([4000, 3000, 3000])).toBe('40 / 30 / 30 %');
  });
});
