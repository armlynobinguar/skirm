import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  connect: vi.fn(),
  getFhevmInstance: vi.fn(),
}));

vi.mock('@/lib/zama/wallet', () => ({ connectEvmWallet: m.connect, getInjectedProvider: () => null }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: m.getFhevmInstance }));

import { lockDecryptSession, peekDecryptSession, SESSION_STORAGE_KEY } from '@/lib/zama/session';
import { RevealSession } from './RevealSession';

const USER = '0x1111111111111111111111111111111111111111';

function setup() {
  const instance = {
    generateKeypair: vi.fn(() => ({ publicKey: 'pub', privateKey: 'priv' })),
    createEIP712: vi.fn(() => ({ domain: {}, types: { UserDecryptRequestVerification: [] }, message: {} })),
  };
  const signer = { signTypedData: vi.fn(async () => '0xsig') };
  m.getFhevmInstance.mockResolvedValue(instance);
  m.connect.mockResolvedValue({ address: USER, chainId: 11155111, eip1193: {}, signer });
  return { instance, signer };
}

beforeEach(() => {
  vi.clearAllMocks();
  lockDecryptSession();
});

describe('RevealSession', () => {
  it('signs once on "Reveal my data", then shows the session and locks it', async () => {
    const { signer } = setup();
    render(<RevealSession />);
    await userEvent.click(screen.getByTestId('zama-session-reveal'));

    expect(await screen.findByTestId('zama-session-lock')).toBeInTheDocument();
    expect(screen.getByTestId('zama-reveal-session')).toHaveTextContent('🔓 Revealed for this session · Lock');
    expect(signer.signTypedData).toHaveBeenCalledTimes(1);
    expect(peekDecryptSession()?.account).toBe(USER);

    await userEvent.click(screen.getByTestId('zama-session-lock'));
    expect(screen.getByTestId('zama-session-reveal')).toHaveTextContent('Reveal my data');
    expect(peekDecryptSession()).toBeNull();
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('every indicator on the page follows the same session', async () => {
    setup();
    render(
      <>
        <RevealSession />
        <RevealSession />
      </>,
    );
    await userEvent.click(screen.getAllByTestId('zama-session-reveal')[0]!);
    expect(await screen.findAllByTestId('zama-session-lock')).toHaveLength(2);
  });

  it('shows a rejected signature and stays locked', async () => {
    const { signer } = setup();
    signer.signTypedData.mockRejectedValue(Object.assign(new Error('denied'), { code: 4001 }));
    render(<RevealSession />);
    await userEvent.click(screen.getByTestId('zama-session-reveal'));
    expect(await screen.findByRole('alert')).toHaveTextContent('rejected');
    expect(screen.getByTestId('zama-reveal-session')).toHaveAttribute('data-state', 'locked');
  });
});
