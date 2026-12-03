import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Achievements, AchievementView } from '@/lib/api/types';
import { config } from '@/lib/config';
import { renderWithProviders } from '@/test/render';
import { AchievementsCard } from './AchievementsCard';

// Zama badges are off unless a test turns them on; the slot renders the badge directly (no next/dynamic).
const zb = vi.hoisted(() => ({ on: false }));
vi.mock('@/features/zama/badges/enabled', () => ({ zamaBadgesOn: () => zb.on }));
vi.mock('@/features/zama/badges/ZamaBadgeSlot', async () => {
  const { ZamaBadge } = await import('@/features/zama/badges/ZamaBadge');
  return { ZamaBadgeSlot: ZamaBadge };
});

const item = (o: Partial<AchievementView> = {}): AchievementView => ({
  id: 'first_win',
  title: 'First win',
  detail: 'Win a match',
  target: 1,
  progress: 1,
  unlocked: true,
  unlockedAt: '2026-11-03T10:00:00.000Z',
  cosmetic: null,
  badge: null,
  ...o,
});

const data = (badge: AchievementView['badge'] = null): Achievements => ({
  streak: { current: 2, best: 4, playedToday: true },
  achievements: [
    item({ badge }),
    item({ id: 'first_match', title: 'First drop', detail: 'Play your first match', badge: { status: 'local', tokenId: 't', txHash: 'noop:x', owner: 'acc', mintedAt: null } }),
    item({
      id: 'wins_25',
      title: 'Veteran',
      detail: 'Win 25 matches',
      target: 25,
      progress: 4,
      unlocked: false,
      unlockedAt: null,
      cosmetic: { id: 'outfit_obsidian', name: 'Obsidian outfit' },
    }),
  ],
});

describe('S16 achievements card', () => {
  // Badges are minted on the legacy NEAR badges contract: these cases run with NEAR on.
  beforeEach(() => {
    config.near.enabled = true;
  });
  afterEach(() => {
    config.near.enabled = false;
  });

  it('lists progress, unlocks, rewards and badge state', async () => {
    renderWithProviders(<AchievementsCard />, { handle: 'ada', api: { achievements: async () => data() } });
    const card = await screen.findByTestId('s16-achievements');
    await waitFor(() => expect(card).toHaveTextContent('2 of 3 · best streak 4'));
    expect(screen.getByTestId('achievement-wins_25')).toHaveTextContent('Reward: Obsidian outfit');
    expect(screen.getByRole('progressbar', { name: 'Veteran: 4 of 25' })).toBeInTheDocument();
    expect(screen.queryByTestId('achievement-wins_25-mint')).not.toBeInTheDocument();
    expect(screen.getByTestId('achievement-first_match-badge')).toHaveTextContent('Badge (local)');
    expect(screen.getByTestId('achievement-first_win-mint')).toHaveTextContent('Mint badge');
  });

  it('mints an unlocked achievement as a badge', async () => {
    let minted = false;
    const { user, api } = renderWithProviders(<AchievementsCard />, {
      handle: 'ada',
      api: {
        achievements: async () =>
          data(minted ? { status: 'local', tokenId: 'first_win:acc', txHash: 'noop:y', owner: 'acc', mintedAt: null } : null),
        mintBadge: async () => {
          minted = true;
          return { badge: { status: 'local', tokenId: 'first_win:acc', txHash: 'noop:y', owner: 'acc', mintedAt: null } };
        },
      },
    });
    await user.click(await screen.findByTestId('achievement-first_win-mint'));
    expect(api.mintBadge).toHaveBeenCalledWith('first_win');
    expect(await screen.findByTestId('achievement-first_win-badge')).toHaveTextContent('Badge (local)');
    expect(await screen.findByText('First win badge minted')).toBeInTheDocument();
  });

  it('offers a retry after a failed mint', async () => {
    renderWithProviders(<AchievementsCard />, {
      handle: 'ada',
      api: { achievements: async () => data({ status: 'failed', tokenId: 't', txHash: null, owner: 'a', mintedAt: null }) },
    });
    expect(await screen.findByTestId('achievement-first_win-mint')).toHaveTextContent('Retry mint');
  });
});

describe('S16 achievements card with NEAR off (the default)', () => {
  it('lists achievements without badges or minting', async () => {
    renderWithProviders(<AchievementsCard />, { handle: 'ada', api: { achievements: async () => data() } });
    const card = await screen.findByTestId('s16-achievements');
    await waitFor(() => expect(card).toHaveTextContent('2 of 3 · best streak 4'));
    expect(screen.queryByTestId('achievement-first_win-mint')).not.toBeInTheDocument();
    expect(screen.queryByTestId('achievement-first_match-badge')).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent(/NEAR/);
  });
});

describe('S16 achievements card with Zama badges on Sepolia', () => {
  beforeEach(() => {
    zb.on = true;
  });
  afterEach(() => {
    zb.on = false;
  });

  const sepoliaBadge = (status: 'minted' | 'pending' = 'minted') => ({
    status,
    chain: 'sepolia' as const,
    tokenId: 'sepolia:0x1',
    txHash: status === 'minted' ? `0x${'ef'.repeat(32)}` : null,
    owner: '0x00000000000000000000000000000000000000a1',
    mintedAt: null,
  });

  it('shows the Sepolia chip, the reveal and Mint badge for a local record', async () => {
    renderWithProviders(<AchievementsCard />, { handle: 'ada', api: { achievements: async () => data(sepoliaBadge()) } });
    const chip = await screen.findByTestId('achievement-first_win-badge');
    expect(chip).toHaveTextContent('Badge 🔒 on Sepolia');
    expect(chip.getAttribute('href')).toMatch(/\/tx\/0x/);
    expect(screen.getByTestId('achievement-first_win-reveal')).toHaveTextContent('Reveal the stat');
    // first_match only has a local record: it can still go on chain.
    expect(screen.getByTestId('achievement-first_match-mint')).toHaveTextContent('Mint badge');
    expect(screen.getByTestId('s16-achievements')).toHaveTextContent('only you can reveal the number behind it');
    expect(screen.getByTestId('s16-achievements')).not.toHaveTextContent(/NEAR/);
  });

  it('mints on Sepolia when the player asks', async () => {
    let minted = false;
    const { user, api } = renderWithProviders(<AchievementsCard />, {
      handle: 'ada',
      api: {
        achievements: async () => data(minted ? sepoliaBadge() : null),
        mintBadge: async () => {
          minted = true;
          return { badge: sepoliaBadge() };
        },
      },
    });
    await user.click(await screen.findByTestId('achievement-first_win-mint'));
    expect(api.mintBadge).toHaveBeenCalledWith('first_win');
    expect(await screen.findByText('First win badge minted')).toBeInTheDocument();
    expect(await screen.findByTestId('achievement-first_win-badge')).toHaveTextContent('Badge 🔒 on Sepolia');
  });

  it('shows a pending mint', async () => {
    renderWithProviders(<AchievementsCard />, { handle: 'ada', api: { achievements: async () => data(sepoliaBadge('pending')) } });
    expect(await screen.findByTestId('achievement-first_win-badge')).toHaveTextContent('Minting on Sepolia…');
    expect(screen.queryByTestId('achievement-first_win-mint')).not.toBeInTheDocument();
  });
});
