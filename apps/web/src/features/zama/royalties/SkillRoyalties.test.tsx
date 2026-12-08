// The writer's royalties card with the chain, wallet and relayer faked: public counts, a reveal of the
// writer's own accrued and claimed amounts (and one version's earnings in the editor), a claim, the
// "nothing to claim" case, and nothing at all while SkillRoyalties is not deployed.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { ROYALTIES, WALLET, cfg, m } = vi.hoisted(() => ({
  ROYALTIES: '0x00000000000000000000000000000000000000bb',
  WALLET: '0x1111111111111111111111111111111111111111',
  cfg: { royalties: '0x00000000000000000000000000000000000000bb' as string | null },
  m: { connect: vi.fn(), reveal: vi.fn() },
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: {
    enabled: true,
    chainId: 11155111,
    rpcUrl: 'http://127.0.0.1:1',
    explorerUrl: 'https://sepolia.etherscan.io',
    contracts: {
      credits: null,
      match: null,
      get royalties() {
        return cfg.royalties;
      },
    },
  },
}));
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), connectEvmWallet: m.connect }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: vi.fn(async () => ({})) }));
vi.mock('./royalties', async (orig) => ({ ...(await orig<typeof import('./royalties')>()), revealRoyalties: m.reveal }));

import { SkillRoyalties } from './SkillRoyalties';
import { skillRef, type RoyaltiesApi, type WriterRecord } from './royalties';

const H = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as `0x${string}`;

function fakeApi(record: WriterRecord) {
  const state = { record: { ...record } };
  const api: RoyaltiesApi = {
    writer: vi.fn(async () => ({ ...state.record })),
    handles: vi.fn(async (_a: string, ref?: `0x${string}`) => ({ accrued: H(1), claimed: H(2), earned: ref ? H(3) : null })),
    claim: vi.fn(async () => {
      state.record.claims++;
    }),
  };
  return { api, factory: vi.fn(() => api) };
}

beforeEach(() => {
  vi.clearAllMocks();
  cfg.royalties = ROYALTIES;
  m.connect.mockResolvedValue({ address: WALLET, chainId: 11155111, eip1193: { request: vi.fn() }, provider: {}, signer: {} });
});

describe('SkillRoyalties', () => {
  it('renders nothing while SkillRoyalties is not deployed', () => {
    cfg.royalties = null;
    const { container } = render(<SkillRoyalties />);
    expect(container.innerHTML).toBe('');
  });

  it('shows no amount until the writer reveals its own, then the counts and both totals', async () => {
    const { api, factory } = fakeApi({ accruals: 3, claims: 1 });
    m.reveal.mockResolvedValue({ accrued: 2_500_000n, claimed: 1_250_000n, earned: null });
    render(<SkillRoyalties api={factory} />);
    expect(screen.getByTestId('zama-royalties')).not.toHaveTextContent('2.5');
    expect(screen.getByTestId('zama-who-royalties')).toHaveTextContent('Who can see this?');

    await userEvent.click(screen.getByTestId('zama-royalties-reveal'));
    expect(await screen.findByTestId('zama-royalties-amounts')).toHaveTextContent('Accrued 2.5 cSKIRM');
    expect(screen.getByTestId('zama-royalties-amounts')).toHaveTextContent('Claimed 1.25 cSKIRM');
    expect(screen.getByTestId('zama-royalties-record')).toHaveTextContent('Earned 3 times · claimed 1 time');
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({ address: WALLET }), ROYALTIES);
    expect(api.handles).toHaveBeenCalledWith(WALLET, undefined);
    expect(m.reveal).toHaveBeenCalledWith({}, {}, ROYALTIES, { accrued: H(1), claimed: H(2), earned: null });
    expect(screen.queryByTestId('zama-royalties-earned')).not.toBeInTheDocument();
  });

  it('in the editor, also reveals what this version earned', async () => {
    const { api, factory } = fakeApi({ accruals: 1, claims: 0 });
    m.reveal.mockResolvedValue({ accrued: 1_000_000n, claimed: 0n, earned: 4_000_000n });
    render(<SkillRoyalties skill={{ id: 'skl_a', version: 2 }} api={factory} />);
    await userEvent.click(screen.getByTestId('zama-royalties-reveal'));
    expect(await screen.findByTestId('zama-royalties-earned')).toHaveTextContent('This version earned 4 cSKIRM in all');
    expect(api.handles).toHaveBeenCalledWith(WALLET, skillRef('skl_a', 2));
  });

  it('claims, then shows the new claim count and hides the stale amounts', async () => {
    const { api, factory } = fakeApi({ accruals: 2, claims: 0 });
    m.reveal.mockResolvedValue({ accrued: 2_000_000n, claimed: 0n, earned: null });
    render(<SkillRoyalties api={factory} />);
    await userEvent.click(screen.getByTestId('zama-royalties-reveal'));
    await screen.findByTestId('zama-royalties-amounts');
    await userEvent.click(screen.getByTestId('zama-royalties-claim'));
    expect(await screen.findByTestId('zama-royalties-claimed')).toHaveTextContent('Claimed');
    expect(api.claim).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('zama-royalties-amounts')).not.toBeInTheDocument();
    expect(screen.getByTestId('zama-royalties-record')).toHaveTextContent('claimed 1 time');
  });

  it('does not send a claim for a wallet that never earned', async () => {
    const { api, factory } = fakeApi({ accruals: 0, claims: 0 });
    render(<SkillRoyalties api={factory} />);
    await userEvent.click(screen.getByTestId('zama-royalties-claim'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing to claim yet');
    expect(api.claim).not.toHaveBeenCalled();
  });
});
