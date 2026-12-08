// The Exchange, skill detail, My skills and the editor with NEAR off (the default): no NEAR word,
// price, wallet, listing, royalty or backing; the sealed cSKIRM auctions stand in.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '@/lib/config';
import type { ApiClient } from '@/lib/api/client';
import { meFixture } from '@/test/fixtures';
import { renderWithProviders } from '@/test/render';
import { MarketplaceScreen } from './MarketplaceScreen';
import { MySkillsScreen } from './MySkillsScreen';
import { SkillDetailScreen } from './SkillDetailScreen';
import { SkillEditorScreen } from './SkillEditorScreen';
import {
  ME_ID,
  SKILL_ID,
  marketCardFixture,
  marketDetailFixture,
  skillRowFixture,
  skillWithTextFixture,
} from './testFixtures';

// The Zama slots render nothing without NEXT_PUBLIC_ZAMA_ENABLED; stand-ins show where they mount.
vi.mock('@/features/zama/auctions/ZamaAuctionSlots', () => ({
  ZamaAuctionsSlot: () => <div data-testid="zama-auctions-slot" />,
  ZamaSkillAuctionSlot: ({ canStart }: { canStart: boolean }) => <div data-testid="zama-skill-auction-slot" data-can-start={String(canStart)} />,
}));

vi.mock('@/features/zama/royalties/ZamaRoyaltiesSlot', () => ({
  ZamaRoyaltiesSlot: ({ skill }: { skill?: { id: string; version: number } }) => <div data-testid="zama-royalties-slot" data-skill={skill ? `${skill.id}:${skill.version}` : ''} />,
}));

afterEach(() => window.history.replaceState(null, '', '/'));

const noNear = () => {
  const text = document.body.textContent ?? '';
  expect(text).not.toMatch(/NEAR/);
  expect(text).not.toMatch(/\.testnet/);
  expect(text).not.toMatch(/yocto/i);
};

const nearCreator = { id: 'acc_01J0000000000000000000TIDE', handle: 'tidecaller', nearAccountId: 'tide.testnet' };

function base(o: Partial<ApiClient> = {}): Partial<ApiClient> {
  return {
    me: async () => meFixture(),
    market: async () => [marketCardFixture({ creator: nearCreator })],
    marketSkill: async () => marketDetailFixture({ skill: { ...marketCardFixture().skill, creatorAccount: nearCreator } }),
    skill: async () => skillWithTextFixture(),
    ...o,
  };
}

describe('NEAR off', () => {
  it('is off by default', () => {
    expect(config.near.enabled).toBe(false);
  });

  it('Exchange: sealed auctions and skills by proof, no NEAR price, price sort or backing link', async () => {
    renderWithProviders(<MarketplaceScreen />, { handle: 'ada', api: base() });
    const card = await screen.findByTestId(`s09-card-${SKILL_ID}`);
    expect(screen.getByTestId('zama-auctions-slot')).toBeInTheDocument();
    expect(screen.getByTestId('s09-kicker')).toHaveTextContent('Sealed bids · cSKIRM on Sepolia');
    expect(within(card).queryByTestId('s09-price')).not.toBeInTheDocument();
    expect(within(card).getByText('by tidecaller')).toBeInTheDocument();
    expect(within(card).getByTestId('s09-proof')).toHaveTextContent('Won 63% of 16 ranked');
    expect(screen.queryByTestId('s09-backing')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('s09-sort')).queryByText('Price, low to high')).not.toBeInTheDocument();
    noNear();
  });

  it('skill detail: no price, buy, resale, royalty or sales; the sealed auction slot instead', async () => {
    renderWithProviders(<SkillDetailScreen skillId={SKILL_ID} />, { handle: 'ada', api: base() });
    expect(await screen.findByTestId('s10-name')).toHaveTextContent('Dam First');
    expect(screen.getByTestId('zama-skill-auction-slot')).toHaveAttribute('data-can-start', 'false');
    expect(screen.getByTestId('s10-creator')).toHaveTextContent('by tidecaller');
    for (const id of ['s10-price', 's10-buy', 's10-buy-signin', 's10-list', 's10-list-price', 's10-sales', 's10-backing'])
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    expect(screen.queryByText(/royalty/i)).not.toBeInTheDocument();
    noNear();
  });

  it('skill detail: a holder can start a sealed auction and equip, never list in NEAR', async () => {
    renderWithProviders(<SkillDetailScreen skillId={SKILL_ID} />, {
      handle: 'ada',
      api: base({ marketSkill: async () => marketDetailFixture({ owned: true, listing: undefined }) }),
    });
    expect(await screen.findByTestId('zama-skill-auction-slot')).toHaveAttribute('data-can-start', 'true');
    expect(screen.getByTestId('s10-equip')).toBeInTheDocument();
    expect(screen.queryByTestId('s10-list')).not.toBeInTheDocument();
    noNear();
  });

  it('My skills: no royalties column or NEAR wallet note', async () => {
    renderWithProviders(<MySkillsScreen />, {
      handle: 'ada',
      api: {
        me: async () => meFixture(),
        skills: async () => [skillRowFixture({ status: 'Minted', royaltiesYocto: '75000000000000000000000' } as never)],
      },
    });
    expect(await screen.findByTestId(`s07-skill-row-${SKILL_ID}`)).toHaveTextContent('v1 · Minted');
    expect(screen.queryByTestId('s07-royalties')).not.toBeInTheDocument();
    expect(screen.queryByText(/royalt/i)).not.toBeInTheDocument();
    noNear();
  });

  it('editor: mints with no wallet and no royalty field, and says so without NEAR', async () => {
    const { user, api } = renderWithProviders(<SkillEditorScreen skillId={SKILL_ID} />, {
      handle: 'ada',
      api: base({
        me: async () => meFixture({ account: { id: ME_ID, handle: 'ada', nearAccountId: null } }),
        mintSkill: async () => ({ tokenId: `${SKILL_ID}:1`, status: 'pending', benchmark: { status: 'queued' } }),
      }),
    });
    await screen.findByTestId('s08-prompt');
    expect(screen.queryByTestId('s08-royalty')).not.toBeInTheDocument();
    expect(screen.getByTestId('s08-mint-note')).toHaveTextContent('sealed cSKIRM auction');
    noNear();
    await user.click(screen.getByTestId('s08-mint'));
    await waitFor(() => expect(api.mintSkill).toHaveBeenCalledWith(SKILL_ID, 1));
    expect(screen.queryByTestId('m01-connect-wallet')).not.toBeInTheDocument();
    expect(await screen.findByText('Dam First is minted')).toBeInTheDocument();
    noNear();
  });

  it('My skills: the confidential royalties card on the written tab instead of NEAR royalties', async () => {
    const { user } = renderWithProviders(<MySkillsScreen />, {
      handle: 'ada',
      api: { me: async () => meFixture(), skills: async () => [skillRowFixture({ status: 'Minted' } as never)] },
    });
    await screen.findByTestId(`s07-skill-row-${SKILL_ID}`);
    expect(screen.getByTestId('zama-royalties-slot')).toHaveAttribute('data-skill', '');
    await user.click(screen.getByRole('tab', { name: /Owned/ }));
    expect(screen.queryByTestId('zama-royalties-slot')).not.toBeInTheDocument();
    noNear();
  });

  it('editor: a minted version shows its confidential royalties, a draft does not', async () => {
    renderWithProviders(<SkillEditorScreen skillId={SKILL_ID} />, {
      handle: 'ada',
      api: base({ skill: async () => skillWithTextFixture({ status: 'Minted', tokenId: `${SKILL_ID}:1` } as never) }),
    });
    await screen.findByTestId('s08-prompt');
    expect(screen.getByTestId('zama-royalties-slot')).toHaveAttribute('data-skill', `${SKILL_ID}:1`);
    expect(screen.queryByTestId('s08-royalty')).not.toBeInTheDocument();
    noNear();
  });

  it('editor: no royalties card on a draft', async () => {
    renderWithProviders(<SkillEditorScreen skillId={SKILL_ID} />, { handle: 'ada', api: base() });
    await screen.findByTestId('s08-prompt');
    expect(screen.queryByTestId('zama-royalties-slot')).not.toBeInTheDocument();
  });
});
