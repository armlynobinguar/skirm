import { screen, waitFor, within } from '@testing-library/react';
import { evmLinkMessage } from '@skirm/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { meFixture } from '@/test/fixtures';
import { renderWithProviders } from '@/test/render';

const { TOKEN, USER, SEALED, ZERO } = vi.hoisted(() => ({
  TOKEN: '0x00000000000000000000000000000000000000aA',
  USER: '0x1111111111111111111111111111111111111111',
  SEALED: `0x${'01'.repeat(32)}`,
  ZERO: `0x${'00'.repeat(32)}`,
}));

const m = vi.hoisted(() => ({
  restore: vi.fn(),
  connect: vi.fn(),
  getBalance: vi.fn(),
  signMessage: vi.fn(),
  readBalanceHandle: vi.fn(),
  readFaucet: vi.fn(),
  claimFaucet: vi.fn(),
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, rpcUrl: '', explorerUrl: 'https://sepolia.etherscan.io', contracts: { credits: TOKEN } },
}));
vi.mock('@/lib/zama/wallet', () => ({ restoreEvmWallet: m.restore, connectEvmWallet: m.connect }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: vi.fn() }));
vi.mock('@/features/zama/credits/credits', async (orig) => ({
  ...(await orig<typeof import('@/features/zama/credits/credits')>()),
  readBalanceHandle: m.readBalanceHandle,
  readFaucet: m.readFaucet,
  claimFaucet: m.claimFaucet,
}));

import { GetStartedOnSepolia } from './GetStartedOnSepolia';

const ETH = 10n ** 18n;
const conn = (chainId = 11155111) => ({
  address: USER,
  chainId,
  eip1193: { request: vi.fn() },
  provider: { getBalance: m.getBalance },
  signer: { signMessage: m.signMessage },
});
const state = (id: string) => screen.getByTestId(`zama-onboarding-${id}`).getAttribute('data-state');

/** Signed in as ada (meFixture) with the given linked address and drip status. */
const signedIn = (o: { linked?: string | null; drip?: object } = {}) => ({
  handle: 'ada',
  api: {
    me: async () => meFixture(),
    evmLink: vi.fn(async () => ({ address: o.linked === undefined ? USER.toLowerCase() : o.linked })),
    zamaDripStatus: async () => (o.drip ?? { enabled: true, amountWei: '500000000000000', address: USER.toLowerCase(), nextAt: null }) as never,
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  m.restore.mockResolvedValue(null);
  m.getBalance.mockResolvedValue(0n);
  m.readBalanceHandle.mockResolvedValue(ZERO);
  m.readFaucet.mockResolvedValue({ amount: 1_000_000_000n, availableAt: 0 });
});

describe('Get started on Sepolia', () => {
  it('starts with the wallet step, then shows live chain state once connected (signed out)', async () => {
    m.connect.mockResolvedValue(conn());
    const { user } = renderWithProviders(<GetStartedOnSepolia />);
    const connect = await screen.findByTestId('zama-onboarding-connect');
    expect(screen.getByTestId('zama-onboarding-count')).toHaveTextContent('0/4');
    expect([state('wallet'), state('link'), state('eth'), state('cskirm')]).toEqual(['ready', 'waiting', 'waiting', 'waiting']);

    await user.click(connect);
    await waitFor(() => expect(state('wallet')).toBe('done'));
    expect(m.getBalance).toHaveBeenCalledWith(USER);
    // Signed out: linking asks for sign-in, test ETH comes from the public faucet only.
    expect(within(screen.getByTestId('zama-onboarding-link')).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/');
    expect(state('eth')).toBe('ready');
    expect(screen.queryByTestId('zama-onboarding-drip')).not.toBeInTheDocument();
    expect(screen.getByTestId('zama-onboarding-faucet-link')).toHaveAttribute(
      'href',
      'https://cloud.google.com/application/web3/faucet/ethereum/sepolia',
    );
    expect(state('cskirm')).toBe('waiting');
  });

  it('offers a switch to Sepolia when the wallet is on another network', async () => {
    m.restore.mockResolvedValue(conn(1));
    renderWithProviders(<GetStartedOnSepolia />);
    expect(await screen.findByTestId('zama-onboarding-switch')).toHaveTextContent('Switch to Sepolia');
    expect(state('wallet')).toBe('ready');
    expect(m.getBalance).not.toHaveBeenCalled();
  });

  it('links the wallet address with one signature', async () => {
    m.restore.mockResolvedValue(conn());
    m.signMessage.mockResolvedValue('0xsig');
    const opts = signedIn({ linked: null });
    const { user, api } = renderWithProviders(<GetStartedOnSepolia />, {
      ...opts,
      api: { ...opts.api, linkEvm: async (b) => ({ address: b.address }) },
    });
    const button = await screen.findByTestId('zama-onboarding-link-button');
    api.evmLink.mockResolvedValue({ address: USER.toLowerCase() });
    await user.click(button);
    expect(m.signMessage).toHaveBeenCalledWith(evmLinkMessage(meFixture().account.id, USER.toLowerCase()));
    expect(api.linkEvm).toHaveBeenCalledWith({ address: USER.toLowerCase(), signature: '0xsig' });
    await waitFor(() => expect(state('link')).toBe('done'));
  });

  it('drips test ETH to the linked address and picks the new balance up from the chain', async () => {
    m.restore.mockResolvedValue(conn());
    const opts = signedIn();
    const { user, api } = renderWithProviders(<GetStartedOnSepolia />, {
      ...opts,
      api: {
        ...opts.api,
        zamaDrip: async () => {
          m.getBalance.mockResolvedValue(500_000_000_000_000n);
          return { status: 'sent', address: USER.toLowerCase(), amountWei: '500000000000000', txHash: '0xfeed' };
        },
      },
    });
    const drip = await screen.findByTestId('zama-onboarding-drip');
    await waitFor(() => expect(drip).toHaveTextContent('Get 0.0005 test ETH'));
    expect(screen.getByTestId('zama-onboarding-faucet-link')).toHaveTextContent('or the public Sepolia faucet');
    await user.click(drip);
    expect(api.zamaDrip).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(state('eth')).toBe('done'));
    expect(screen.getByTestId('zama-onboarding-eth-balance')).toHaveTextContent('0.0005 Sepolia ETH');
    expect(state('cskirm')).toBe('ready');
  });

  it('explains a drip cooldown and points at the public faucet', async () => {
    m.restore.mockResolvedValue(conn());
    const opts = signedIn();
    const retryAt = new Date(Date.now() + 5 * 3600_000 + 30 * 60_000).toISOString();
    const { user } = renderWithProviders(<GetStartedOnSepolia />, {
      ...opts,
      api: {
        ...opts.api,
        zamaDrip: async () => Promise.reject(new ApiError(429, 'drip_cooldown', 'one a day', { retryAt })),
      },
    });
    await user.click(await screen.findByTestId('zama-onboarding-drip'));
    expect(await screen.findByTestId('zama-onboarding-error')).toHaveTextContent(/Next one in 5h (29|30)m, or use the public faucet/);
    expect(screen.getByTestId('zama-onboarding-faucet-link')).toBeInTheDocument();
  });

  it('shows the faucet link only when the drip is off', async () => {
    m.restore.mockResolvedValue(conn());
    renderWithProviders(<GetStartedOnSepolia />, signedIn({ drip: { enabled: false } }));
    expect(await screen.findByTestId('zama-onboarding-faucet-link')).toHaveTextContent('Get Sepolia ETH from the public faucet');
    expect(screen.queryByTestId('zama-onboarding-drip')).not.toBeInTheDocument();
  });

  it('claims test cSKIRM once there is gas, then reads the sealed balance', async () => {
    m.restore.mockResolvedValue(conn());
    m.getBalance.mockResolvedValue(ETH / 100n);
    m.claimFaucet.mockImplementation(async () => {
      m.readBalanceHandle.mockResolvedValue(SEALED);
      return '0xtx';
    });
    const { user } = renderWithProviders(<GetStartedOnSepolia />, signedIn());
    const claim = await screen.findByTestId('zama-onboarding-claim');
    await waitFor(() => expect(claim).not.toBeDisabled());
    await user.click(claim);
    expect(m.claimFaucet).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('zama-onboarding-done')).toHaveTextContent("You're set");
    expect(screen.getByTestId('zama-onboarding-count')).toHaveTextContent('4/4');
  });

  it('hides itself on the Credits page once every step is done', async () => {
    m.restore.mockResolvedValue(conn());
    m.getBalance.mockResolvedValue(ETH / 100n);
    m.readBalanceHandle.mockResolvedValue(SEALED);
    const { api } = renderWithProviders(<GetStartedOnSepolia hideWhenDone />, signedIn());
    await waitFor(() => expect(api.evmLink).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('zama-onboarding')).not.toBeInTheDocument());
  });
});
