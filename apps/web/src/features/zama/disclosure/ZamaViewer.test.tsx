// The /zama/viewer page with the wallet, ACL and relayer faked: the wallet the value was shared with
// decrypts it; any other wallet sees "Not shared with this wallet".
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ restore: vi.fn(), connect: vi.fn(), decrypt: vi.fn() }));
vi.mock('@/lib/zama/config', async (orig) => {
  const real = await orig<typeof import('@/lib/zama/config')>();
  return { ...real, zamaConfig: { ...real.zamaConfig, enabled: true, chainId: 11155111, rpcUrl: 'http://127.0.0.1:1' } };
});
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), restoreEvmWallet: m.restore, connectEvmWallet: m.connect }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: vi.fn(async () => ({})) }));
vi.mock('@/lib/zama/fhe', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/fhe')>()), userDecryptUint: m.decrypt }));

import type { AclApi, ShareLink } from './disclosure';
import { ZamaViewer } from './ZamaViewer';

const OWNER = '0x1111111111111111111111111111111111111111';
const VIEWER = '0x2222222222222222222222222222222222222222';
const STRANGER = '0x3333333333333333333333333333333333333333';
const CREDITS = '0x00000000000000000000000000000000000000c5';
const HANDLE = `0x${'ab'.repeat(32)}` as const;
const link: ShareLink = { kind: 'balance', owner: OWNER, handle: HANDLE, contract: CREDITS, viewer: VIEWER };

const conn = (address: string, chainId = 11155111) => ({ address, chainId, signer: { s: address }, provider: {}, eip1193: {} });
const acl = (allowed: string[]): AclApi => ({
  canRead: vi.fn(async (_h: string, who: string) => allowed.map((a) => a.toLowerCase()).includes(who.toLowerCase())),
  grant: vi.fn(),
});
const still = () => Promise.resolve(HANDLE);

beforeEach(() => {
  vi.clearAllMocks();
  m.restore.mockResolvedValue(null);
});

describe('ZamaViewer', () => {
  it('lets the wallet it was shared with decrypt the value', async () => {
    m.restore.mockResolvedValue(conn(VIEWER));
    m.decrypt.mockResolvedValue(1_250_000_000n);
    const api = acl([OWNER, VIEWER]);
    render(<ZamaViewer link={link} api={api} currentHandle={still} />);
    expect(screen.getByText(/A shared cSKIRM balance/)).toBeInTheDocument();
    await userEvent.click(await screen.findByTestId('zama-viewer-decrypt'));
    expect(await screen.findByTestId('zama-viewer-value')).toHaveTextContent('1,250 cSKIRM');
    expect(api.canRead).toHaveBeenCalledWith(HANDLE, VIEWER);
    expect(m.decrypt).toHaveBeenCalledWith({}, { s: VIEWER }, { handle: HANDLE, contractAddress: CREDITS });
    expect(screen.queryByTestId('zama-viewer-denied')).not.toBeInTheDocument();
  });

  it('shows "Not shared with this wallet" to anyone else, and never decrypts', async () => {
    m.restore.mockResolvedValue(conn(STRANGER));
    render(<ZamaViewer link={link} api={acl([OWNER, VIEWER])} currentHandle={still} />);
    expect(await screen.findByTestId('zama-viewer-denied')).toHaveTextContent('Not shared with this wallet');
    expect(screen.getByText(`It was shared with ${VIEWER}. Switch to that wallet to decrypt it.`)).toBeInTheDocument();
    expect(screen.queryByTestId('zama-viewer-decrypt')).not.toBeInTheDocument();
    expect(m.decrypt).not.toHaveBeenCalled();
  });

  it('asks for a wallet first, then checks it', async () => {
    m.connect.mockResolvedValue(conn(STRANGER));
    render(<ZamaViewer link={link} api={acl([OWNER])} currentHandle={still} />);
    await userEvent.click(await screen.findByTestId('zama-viewer-connect'));
    expect(await screen.findByTestId('zama-viewer-denied')).toBeInTheDocument();
  });

  it('says when the value has changed since it was shared', async () => {
    render(<ZamaViewer link={link} api={acl([])} currentHandle={() => Promise.resolve(`0x${'cd'.repeat(32)}` as const)} />);
    expect(await screen.findByText(/It has changed since, and the new one was not shared/)).toBeInTheDocument();
  });

  it('explains an incomplete link', () => {
    render(<ZamaViewer link={null} api={acl([])} />);
    expect(screen.getByTestId('zama-viewer-invalid')).toHaveTextContent(/incomplete/);
  });
});
