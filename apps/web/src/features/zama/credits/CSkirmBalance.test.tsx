import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { TOKEN, USER, HANDLE } = vi.hoisted(() => ({
  TOKEN: '0x00000000000000000000000000000000000000aA',
  USER: '0x1111111111111111111111111111111111111111',
  HANDLE: `0x${'01'.repeat(32)}`,
}));

const m = vi.hoisted(() => ({
  restore: vi.fn(),
  connect: vi.fn(),
  readBalanceHandle: vi.fn(),
  readFaucet: vi.fn(),
  claimFaucet: vi.fn(),
  userDecryptUint: vi.fn(),
  realUserDecryptUint: null as unknown as typeof import('@/lib/zama/fhe')['userDecryptUint'],
  getFhevmInstance: vi.fn(async () => ({})),
  notice: vi.fn((_busy: boolean): string | null => null),
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, rpcUrl: '', explorerUrl: '', contracts: { credits: TOKEN } },
}));
vi.mock('@/lib/zama/wallet', () => ({ restoreEvmWallet: m.restore, connectEvmWallet: m.connect, getInjectedProvider: () => null }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: m.getFhevmInstance }));
vi.mock('@/lib/zama/fhe', async (orig) => {
  const real = await orig<typeof import('@/lib/zama/fhe')>();
  m.realUserDecryptUint = real.userDecryptUint;
  return { ...real, userDecryptUint: m.userDecryptUint };
});
vi.mock('@/features/zama/status/useZamaStatus', () => ({
  useZamaNetwork: () => ({ status: 'ok', degraded: false, notice: m.notice }),
}));
vi.mock('./credits', async (orig) => ({
  ...(await orig<typeof import('./credits')>()),
  creditsAddress: () => TOKEN,
  readBalanceHandle: m.readBalanceHandle,
  readFaucet: m.readFaucet,
  claimFaucet: m.claimFaucet,
}));

import { lockDecryptSession } from '@/lib/zama/session';
import { CSkirmBalance, errorMessage } from './CSkirmBalance';

const conn = (chainId = 11155111) => ({ address: USER, chainId, eip1193: { request: vi.fn() }, provider: {}, signer: {} });

beforeEach(() => {
  vi.clearAllMocks();
  lockDecryptSession();
  m.restore.mockResolvedValue(null);
  m.readBalanceHandle.mockResolvedValue(HANDLE);
  m.readFaucet.mockResolvedValue({ amount: 1_000_000_000n, availableAt: 0 });
  m.notice.mockImplementation(() => null);
});

describe('CSkirmBalance', () => {
  it('asks for an EVM wallet, then shows a sealed balance', async () => {
    m.connect.mockResolvedValue(conn());
    render(<CSkirmBalance />);
    await userEvent.click(await screen.findByTestId('zama-connect'));
    expect(await screen.findByTestId('zama-cskirm-balance')).toHaveTextContent('••••••');
    expect(m.readBalanceHandle).toHaveBeenCalledWith({}, USER, undefined);
  });

  it('reveals the balance with a user decrypt and hides it again', async () => {
    m.restore.mockResolvedValue(conn());
    m.userDecryptUint.mockResolvedValue(1_250_000_000n);
    render(<CSkirmBalance />);
    await userEvent.click(await screen.findByTestId('zama-reveal'));
    expect(await screen.findByTestId('zama-cskirm-balance')).toHaveTextContent('1,250');
    expect(m.userDecryptUint).toHaveBeenCalledWith({}, {}, { handle: HANDLE, contractAddress: TOKEN });
    await userEvent.click(screen.getByTestId('zama-hide'));
    expect(screen.getByTestId('zama-cskirm-balance')).toHaveTextContent('••••••');
    // Share 🔒 sits next to Reveal and covers this balance handle.
    expect(screen.getByTestId('zama-share-open')).toBeEnabled();
  });

  it('reveals again without a second signature, and Lock hides the balance', async () => {
    // The real userDecrypt + session store over a mocked relayer instance and wallet signer.
    m.userDecryptUint.mockImplementation((...a: Parameters<typeof m.realUserDecryptUint>) => m.realUserDecryptUint(...a));
    const instance = {
      generateKeypair: vi.fn(() => ({ publicKey: 'pub', privateKey: 'priv' })),
      createEIP712: vi.fn(() => ({ domain: {}, types: { UserDecryptRequestVerification: [] }, message: {} })),
      userDecrypt: vi.fn(async () => ({ [HANDLE]: 1_250_000_000n })),
    };
    m.getFhevmInstance.mockResolvedValue(instance as never);
    const signer = { getAddress: vi.fn(async () => USER), signTypedData: vi.fn(async () => '0xsig') };
    m.restore.mockResolvedValue({ ...conn(), signer });
    render(<CSkirmBalance />);

    expect(await screen.findByTestId('zama-session-reveal')).toHaveTextContent('Reveal my data');
    await userEvent.click(await screen.findByTestId('zama-reveal'));
    expect(await screen.findByTestId('zama-cskirm-balance')).toHaveTextContent('1,250');
    expect(screen.getByTestId('zama-reveal-session')).toHaveTextContent('🔓 Revealed for this session · Lock');

    await userEvent.click(screen.getByTestId('zama-hide'));
    await userEvent.click(screen.getByTestId('zama-reveal'));
    expect(await screen.findByTestId('zama-cskirm-balance')).toHaveTextContent('1,250');
    expect(signer.signTypedData).toHaveBeenCalledTimes(1);
    expect(instance.userDecrypt).toHaveBeenCalledTimes(2);

    await userEvent.click(screen.getByTestId('zama-session-lock'));
    expect(screen.getByTestId('zama-cskirm-balance')).toHaveTextContent('••••••');
    expect(screen.getByTestId('zama-session-reveal')).toBeInTheDocument();
  });

  it('claims the faucet and re-reads the new handle at the claim’s block', async () => {
    m.restore.mockResolvedValue(conn());
    m.claimFaucet.mockResolvedValue({ hash: '0xtx', block: 42 });
    render(<CSkirmBalance />);
    const button = await screen.findByTestId('zama-faucet');
    await waitFor(() => expect(button).toHaveTextContent('Get 1,000 test credits'));
    m.readFaucet.mockResolvedValue({ amount: 1_000_000_000n, availableAt: Math.floor(Date.now() / 1000) + 3 * 3600 + 60 });
    await userEvent.click(button);
    expect(m.claimFaucet).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('zama-faucet')).toHaveTextContent(/Next claim in 3h/));
    expect(screen.getByTestId('zama-faucet')).toBeDisabled();
    // Pinned to the receipt's block: a lagging node cannot hand back the balance from before the claim.
    expect(m.readBalanceHandle).toHaveBeenLastCalledWith({}, USER, 42);
    expect(m.readFaucet).toHaveBeenLastCalledWith({}, USER, 42);
  });

  it('offers a network switch off Sepolia and shows wallet errors', async () => {
    m.restore.mockResolvedValue(conn(1));
    m.connect.mockRejectedValue(Object.assign(new Error('nope'), { code: 4001 }));
    render(<CSkirmBalance />);
    await userEvent.click(await screen.findByTestId('zama-switch'));
    expect(await screen.findByTestId('zama-error')).toHaveTextContent('rejected');
  });

  it('says the network is slow while a reveal waits on it', async () => {
    m.restore.mockResolvedValue(conn());
    m.notice.mockImplementation((busy) => (busy ? 'Network slow, retrying…' : 'Zama relayer is slow right now.'));
    let finish: (v: bigint) => void = () => {};
    m.userDecryptUint.mockImplementation(() => new Promise<bigint>((r) => (finish = r)));
    render(<CSkirmBalance />);
    expect(await screen.findByTestId('zama-network-notice')).toHaveTextContent('Zama relayer is slow right now.');
    await userEvent.click(await screen.findByTestId('zama-reveal'));
    expect(await screen.findByRole('status')).toHaveTextContent('Network slow, retrying…');
    finish(5_000_000n);
    expect(await screen.findByTestId('zama-cskirm-balance')).toHaveTextContent('5');
    expect(screen.getByTestId('zama-network-notice')).toHaveTextContent('Zama relayer is slow right now.');
  });
});

describe('errorMessage', () => {
  it('prefers ethers short messages', () => {
    expect(errorMessage({ shortMessage: 'execution reverted' })).toBe('execution reverted');
    expect(errorMessage({ code: 'ACTION_REJECTED' })).toMatch(/rejected/);
    expect(errorMessage(null)).toMatch(/went wrong/);
  });
});
