import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AchievementBadge } from '@/lib/api/types';

const HOLDER = '0x00000000000000000000000000000000000000a1';
const BADGES = '0x00000000000000000000000000000000000000b2';
const HANDLE = `0x${'cd'.repeat(32)}`;
const m = vi.hoisted(() => ({
  connect: vi.fn(),
  readStat: vi.fn(),
  decrypt: vi.fn(),
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, explorerUrl: 'https://sepolia.etherscan.io', contracts: { badges: '0x00000000000000000000000000000000000000b2' } },
}));
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), connectEvmWallet: m.connect }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: vi.fn(async () => ({})) }));
vi.mock('@/lib/zama/fhe', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/fhe')>()), userDecryptUint: m.decrypt }));
vi.mock('./badges', async (orig) => ({ ...(await orig<typeof import('./badges')>()), readStatHandle: m.readStat }));

import { ZamaBadge } from './ZamaBadge';
import { badgeExplorerUrl, badgeIdOf } from './badges';
import { zamaBadgesOn } from './enabled';

const TX = `0x${'ef'.repeat(32)}`;
const badge = (o: Partial<AchievementBadge> = {}): AchievementBadge => ({
  status: 'minted',
  chain: 'sepolia',
  tokenId: 'sepolia:0x1',
  txHash: TX,
  owner: HOLDER,
  mintedAt: '2026-11-30T10:00:00.000Z',
  ...o,
});

describe('Sepolia achievement badge', () => {
  beforeEach(() => {
    m.connect.mockReset().mockResolvedValue({ address: HOLDER, chainId: 11155111, eip1193: {}, provider: {}, signer: {} });
    m.readStat.mockReset().mockResolvedValue(HANDLE);
    m.decrypt.mockReset().mockResolvedValue(7n);
  });

  it('is on only with Zama on and SkirmBadges deployed', () => {
    expect(zamaBadgesOn({ enabled: true, contracts: { credits: null, match: null, fog: null, auction: null, badges: BADGES } })).toBe(true);
    expect(zamaBadgesOn({ enabled: true, contracts: { credits: null, match: null, fog: null, auction: null, badges: null } })).toBe(false);
    expect(zamaBadgesOn({ enabled: false, contracts: { credits: null, match: null, fog: null, auction: null, badges: BADGES } })).toBe(false);
  });

  it('derives the badge id and the explorer link', () => {
    expect(badgeIdOf('first_win')).toMatch(/^0x[0-9a-f]{64}$/);
    expect(badgeIdOf('first_win')).not.toBe(badgeIdOf('first_match'));
    expect(badgeExplorerUrl({ txHash: TX, owner: HOLDER })).toBe(`https://sepolia.etherscan.io/tx/${TX}`);
    expect(badgeExplorerUrl({ txHash: null, owner: HOLDER })).toBe(`https://sepolia.etherscan.io/token/${BADGES}?a=${HOLDER}`);
  });

  it('shows the chip with the explorer link and reveals the stat to the holder', async () => {
    const user = userEvent.setup();
    render(<ZamaBadge achievementId="first_win" badge={badge()} />);
    const chip = screen.getByTestId('achievement-first_win-badge');
    expect(chip).toHaveTextContent('Badge 🔒 on Sepolia');
    expect(chip).toHaveAttribute('href', `https://sepolia.etherscan.io/tx/${TX}`);
    await user.click(screen.getByTestId('achievement-first_win-reveal'));
    expect(await screen.findByTestId('achievement-first_win-stat-value')).toHaveTextContent('Stat: 7');
    expect(m.readStat).toHaveBeenCalledWith({}, HOLDER, 'first_win');
    expect(m.decrypt).toHaveBeenCalledWith({}, {}, { handle: HANDLE, contractAddress: BADGES });
  });

  it('asks for the holder wallet when another one is connected', async () => {
    m.connect.mockResolvedValue({ address: '0x00000000000000000000000000000000000000ff', chainId: 11155111, eip1193: {}, provider: {}, signer: {} });
    const user = userEvent.setup();
    render(<ZamaBadge achievementId="first_win" badge={badge()} />);
    await user.click(screen.getByTestId('achievement-first_win-reveal'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Only the holder can reveal it');
    expect(m.decrypt).not.toHaveBeenCalled();
  });

  it('shows a pending mint without a reveal', () => {
    render(<ZamaBadge achievementId="first_win" badge={badge({ status: 'pending', txHash: null, mintedAt: null })} />);
    expect(screen.getByTestId('achievement-first_win-badge')).toHaveTextContent('Minting on Sepolia…');
    expect(screen.queryByTestId('achievement-first_win-reveal')).not.toBeInTheDocument();
  });
});
