// Credits and arena style with NEAR off (the default): no NEAR top-up, wallet or mints.
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CreditsWithRows } from '@/lib/api/types';
import { cosmeticsFixture, meFixture } from '@/test/fixtures';
import { renderWithProviders } from '@/test/render';
import { CosmeticsEditor } from './CosmeticsEditor';
import { CreditsScreen } from './CreditsScreen';

// ZamaCreditsSlot renders nothing without NEXT_PUBLIC_ZAMA_ENABLED; a stand-in shows where it mounts.
vi.mock('@/features/zama/credits/ZamaCreditsSlot', () => ({ ZamaCreditsSlot: () => <div data-testid="zama-credits-slot" /> }));

const noNear = () => {
  const text = document.body.textContent ?? '';
  expect(text).not.toMatch(/NEAR/);
  expect(text).not.toMatch(/\.testnet/);
};

const credits = (o: Partial<CreditsWithRows> = {}): CreditsWithRows => ({
  balance: 1000,
  held: 0,
  allowanceLeft: 60,
  allowanceResetAt: new Date(Math.floor(Date.now() / 86_400_000 + 1) * 86_400_000).toISOString(),
  available: 1060,
  rows: [
    { id: 'l1', type: 'topup', amount: 1000, source: 'paid', note: null, matchId: null, txHash: 'dev:1000000000000000000000000:abc', createdAt: '2026-10-25T10:41:00.000Z' },
    { id: 'l2', type: 'topup', amount: 500, source: 'paid', note: null, matchId: null, txHash: '9QxRabcdefk2Lm', createdAt: '2026-10-24T10:41:00.000Z' },
  ],
  ...o,
});

describe('NEAR off', () => {
  it('Credits: balance, free allowance, the cSKIRM slot and the ledger; no top-up or wallet', async () => {
    renderWithProviders(<CreditsScreen />, {
      handle: 'ada',
      path: '/account/credits',
      api: {
        me: async () => meFixture({ account: { ...meFixture().account, nearAccountId: 'ada.testnet' } }),
        myMatches: async () => [],
        credits: async () => credits(),
      },
    });
    expect(await screen.findByTestId('s15-balance-available')).toHaveTextContent('1,000');
    expect(screen.getByTestId('s15-allowance')).toHaveTextContent('60 / 60');
    expect(screen.getByTestId('zama-credits-slot')).toBeInTheDocument();
    expect(await screen.findByTestId('s15-ledger-row-l1')).toHaveTextContent('Credit top-up');
    expect(screen.getByTestId('s15-ledger-row-l2')).not.toHaveTextContent('9QxR');
    expect(screen.queryByTestId('s15-topup')).not.toBeInTheDocument();
    expect(screen.queryByTestId('s15-wallet')).not.toBeInTheDocument();
    expect(screen.queryByTestId('s15-connect-wallet')).not.toBeInTheDocument();
    expect(document.querySelector('a[href*="nearblocks"]')).toBeNull();
    noNear();
  });

  it('Credits: an empty paid balance points at the free allowance, not a top-up', async () => {
    renderWithProviders(<CreditsScreen />, {
      handle: 'ada',
      path: '/account/credits',
      api: { me: async () => meFixture(), myMatches: async () => [], credits: async () => credits({ balance: 0, rows: [] }) },
    });
    expect(await screen.findByTestId('s15-balance-empty')).toHaveTextContent('The free allowance refills every day');
    noNear();
  });

  it('arena style: owned items are worn, never minted on NEAR', async () => {
    renderWithProviders(<CosmeticsEditor agentId="agt_1" name="Rook" onDone={() => {}} />, {
      handle: 'ada',
      api: {
        me: async () => meFixture(),
        cosmetics: async () =>
          cosmeticsFixture({
            owned: ['skin_ember'],
            mints: { trail_spark: { status: 'minted', txHash: 'TX0', owner: 'old.testnet' } },
            onchain: { standard: 'nep245', contractId: 'cosmetics.playskirm.testnet' },
          }),
      },
    });
    expect(await screen.findByTestId('style-buy-trail_spark')).toBeInTheDocument();
    expect(screen.queryByTestId('style-mint-skin_ember')).not.toBeInTheDocument();
    expect(screen.queryByTestId('style-elsewhere-trail_spark')).not.toBeInTheDocument();
    noNear();
  });
});
