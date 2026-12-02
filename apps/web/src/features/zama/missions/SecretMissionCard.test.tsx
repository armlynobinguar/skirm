import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SecretMissionBoard } from '@/lib/api/zamaTypes';
import { renderWithProviders } from '@/test/render';

const { MISSIONS, USER, FLAG } = vi.hoisted(() => ({
  MISSIONS: '0x00000000000000000000000000000000000005eC',
  USER: '0x1111111111111111111111111111111111111111',
  FLAG: `0x${'0a'.repeat(32)}`,
}));

const m = vi.hoisted(() => ({
  restore: vi.fn(),
  connect: vi.fn(),
  readCompletedHandle: vi.fn(),
  userDecrypt: vi.fn(),
  getFhevmInstance: vi.fn(async () => ({})),
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, rpcUrl: '', explorerUrl: '', contracts: { missions: MISSIONS } },
}));
vi.mock('@/lib/zama/wallet', () => ({ getInjectedProvider: () => null, restoreEvmWallet: m.restore, connectEvmWallet: m.connect, ZamaWalletError: Error }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: m.getFhevmInstance }));
vi.mock('@/lib/zama/fhe', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/fhe')>()), userDecrypt: m.userDecrypt }));
vi.mock('./missions', async (orig) => ({ ...(await orig<typeof import('./missions')>()), readCompletedHandle: m.readCompletedHandle }));

import { SecretMissionCard } from './SecretMissionCard';
import { revealLine, untilReveal } from './missions';

const DAY = 20_426;
const board = (o: Partial<SecretMissionBoard> = {}): SecretMissionBoard => ({
  contract: MISSIONS.toLowerCase(),
  today: {
    day: DAY,
    set: true,
    kind: 'goal_rounds',
    op: 'le',
    title: 'Deliver the goal in at most N = 🔒 rounds',
    endsAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
    revealed: false,
    target: null,
    completions: null,
    submissions: 5,
  },
  yesterday: {
    day: DAY - 1,
    set: true,
    kind: 'win_margin',
    op: 'eq',
    title: 'Win by exactly 2 delivered',
    endsAt: new Date().toISOString(),
    revealed: true,
    target: 4,
    completions: 12,
    submissions: 40,
  },
  ...o,
});

const conn = { address: USER, chainId: 11155111, eip1193: { request: vi.fn() }, provider: {}, signer: {} };

beforeEach(() => {
  vi.clearAllMocks();
  m.restore.mockResolvedValue(null);
  m.connect.mockResolvedValue(conn);
});

describe('SecretMissionCard', () => {
  it('shows the type with N locked and yesterday revealed', async () => {
    renderWithProviders(<SecretMissionCard />, { handle: 'ana', api: { secretMission: async () => board() } });
    expect(await screen.findByTestId('mission-title')).toHaveTextContent('Deliver the goal in at most N = 🔒 rounds');
    expect(screen.getByText('Secret mission 🔒')).toBeInTheDocument();
    expect(screen.getByTestId('mission-reveal')).toHaveTextContent('N was 4 · 12 players completed it');
  });

  it('decrypts only the player’s own flag on "Check my progress"', async () => {
    m.readCompletedHandle.mockResolvedValue(FLAG);
    m.userDecrypt.mockResolvedValue([true]);
    const { user } = renderWithProviders(<SecretMissionCard />, { handle: 'ana', api: { secretMission: async () => board() } });
    await user.click(await screen.findByTestId('mission-check'));
    expect(await screen.findByTestId('mission-progress')).toHaveTextContent('Completed. Only your wallet can see this.');
    expect(m.readCompletedHandle).toHaveBeenCalledWith(conn.provider, DAY, USER);
    expect(m.userDecrypt).toHaveBeenCalledWith({}, conn.signer, [{ handle: FLAG, contractAddress: MISSIONS }]);
  });

  it('says so when no ranked match counted yet (no flag to decrypt)', async () => {
    m.readCompletedHandle.mockResolvedValue(`0x${'0'.repeat(64)}`);
    const { user } = renderWithProviders(<SecretMissionCard />, { handle: 'ana', api: { secretMission: async () => board() } });
    await user.click(await screen.findByTestId('mission-check'));
    expect(await screen.findByTestId('mission-progress')).toHaveTextContent('No ranked match counted yet today.');
    expect(m.userDecrypt).not.toHaveBeenCalled();
  });

  it('claims a completed day through the api', async () => {
    const claim = vi.fn(async (day: number) => ({ day, rewardCredits: 10, allowanceLeft: 50 }));
    const { user } = renderWithProviders(<SecretMissionCard />, { handle: 'ana', api: { secretMission: async () => board(), claimSecretMission: claim } });
    await user.click(await screen.findByTestId('mission-claim'));
    expect(await screen.findByTestId('mission-claimed')).toHaveTextContent('+10 credits');
    expect(claim).toHaveBeenCalledWith(DAY - 1);
  });

  it('renders nothing when the api has missions off', async () => {
    const { container, api } = renderWithProviders(<SecretMissionCard />, {
      handle: 'ana',
      api: { secretMission: async () => Promise.reject(new Error('missions_disabled')) },
    });
    await waitFor(() => expect(api.secretMission).toHaveBeenCalled());
    expect(container.querySelector('[data-testid="zama-secret-mission"]')).toBeNull();
  });
});

describe('helpers', () => {
  it('writes the reveal line and the time left', () => {
    expect(revealLine(board().yesterday)).toBe('N was 4 · 12 players completed it');
    expect(revealLine({ ...board().yesterday, completions: 1 } as SecretMissionBoard['yesterday'])).toBe('N was 4 · 1 player completed it');
    expect(revealLine(board().today)).toBeNull();
    expect(untilReveal('2026-12-02T00:00:00Z', Date.parse('2026-12-01T21:30:00Z'))).toBe('2h 30m');
    expect(untilReveal('2026-12-02T00:00:00Z', Date.parse('2026-12-02T00:00:01Z'))).toBeNull();
  });
});
