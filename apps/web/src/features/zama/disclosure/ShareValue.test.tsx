// "Share 🔒" with the wallet and the ACL faked: address check, the warning, the ACL.allow grant and
// the viewer link; an address that can already read it gets the link without a second transaction.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), connectEvmWallet: m.connect }));

import type { AclApi, SharedValue } from './disclosure';
import { ShareValue } from './ShareValue';

const OWNER = '0x1111111111111111111111111111111111111111';
const VIEWER = '0x2222222222222222222222222222222222222222';
const LADDER = '0x00000000000000000000000000000000000000d8';
const HANDLE = `0x${'ab'.repeat(32)}` as const;
const value: SharedValue = { kind: 'rating', owner: OWNER, handle: HANDLE, contract: LADDER };

function fakeAcl(already = false): AclApi & { canRead: ReturnType<typeof vi.fn>; grant: ReturnType<typeof vi.fn> } {
  return { canRead: vi.fn(async () => already), grant: vi.fn(async () => `0x${'7'.repeat(64)}`) };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.connect.mockResolvedValue({ address: OWNER, chainId: 11155111, signer: {}, provider: {}, eip1193: {} });
});

async function openAndConfirm(addr = VIEWER) {
  await userEvent.click(screen.getByTestId('zama-share-open'));
  await userEvent.type(screen.getByTestId('zama-share-address'), addr);
  await userEvent.click(screen.getByTestId('zama-share-next'));
}

describe('ShareValue', () => {
  it('is disabled with nothing to share', () => {
    render(<ShareValue value={null} />);
    expect(screen.getByTestId('zama-share-open')).toBeDisabled();
  });

  it('refuses a bad address and your own wallet', async () => {
    render(<ShareValue value={value} api={fakeAcl()} />);
    await userEvent.click(screen.getByTestId('zama-share-open'));
    await userEvent.type(screen.getByTestId('zama-share-address'), '0x1234');
    expect(screen.getByText(/full 0x address/)).toBeInTheDocument();
    expect(screen.getByTestId('zama-share-next')).toBeDisabled();
    await userEvent.clear(screen.getByTestId('zama-share-address'));
    await userEvent.type(screen.getByTestId('zama-share-address'), OWNER);
    expect(screen.getByText(/your own wallet/)).toBeInTheDocument();
  });

  it('warns, grants this one handle to that address, then shows the viewer link', async () => {
    const acl = fakeAcl();
    render(<ShareValue value={value} api={acl} />);
    await openAndConfirm();

    const warning = screen.getByTestId('zama-share-warning');
    expect(warning).toHaveTextContent(`This lets ${VIEWER} read this exact ladder rating`);
    expect(warning).toHaveTextContent(/forever/);
    expect(warning).toHaveTextContent(/can't be taken back/);
    expect(acl.grant).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('zama-share-confirm'));
    expect(acl.canRead).toHaveBeenCalledWith(HANDLE, VIEWER);
    expect(acl.grant).toHaveBeenCalledWith(HANDLE, VIEWER);
    expect(await screen.findByTestId('zama-share-done')).toHaveTextContent(/^Shared\./);
    const link = (screen.getByTestId('zama-share-link') as HTMLInputElement).value;
    const q = new URL(link).searchParams;
    expect(new URL(link).pathname).toBe('/zama/viewer');
    expect(Object.fromEntries(q)).toEqual({ k: 'rating', o: OWNER, h: HANDLE, c: LADDER, v: VIEWER });
    expect(screen.getByRole('link', { name: /Transaction/ })).toHaveAttribute('href', expect.stringContaining('/tx/0x7777'));
  });

  it('skips the transaction when that address can already read it', async () => {
    const acl = fakeAcl(true);
    render(<ShareValue value={value} api={acl} />);
    await openAndConfirm();
    await userEvent.click(screen.getByTestId('zama-share-confirm'));
    expect(await screen.findByTestId('zama-share-done')).toHaveTextContent(/Already shared/);
    expect(acl.grant).not.toHaveBeenCalled();
  });

  it('needs the wallet that holds the value', async () => {
    m.connect.mockResolvedValue({ address: VIEWER, chainId: 11155111, signer: {}, provider: {}, eip1193: {} });
    const acl = fakeAcl();
    render(<ShareValue value={value} api={acl} />);
    await openAndConfirm('0x3333333333333333333333333333333333333333');
    await userEvent.click(screen.getByTestId('zama-share-confirm'));
    expect(await screen.findByTestId('zama-share-error')).toHaveTextContent(/only the wallet that holds this ladder rating can share it/);
    expect(acl.grant).not.toHaveBeenCalled();
  });

  it('shows a wallet rejection and keeps the warning open', async () => {
    const acl = fakeAcl();
    acl.grant.mockRejectedValue({ code: 'ACTION_REJECTED' });
    render(<ShareValue value={value} api={acl} />);
    await openAndConfirm();
    await userEvent.click(screen.getByTestId('zama-share-confirm'));
    expect(await screen.findByTestId('zama-share-error')).toHaveTextContent(/rejected/);
    expect(screen.getByTestId('zama-share-warning')).toBeInTheDocument();
  });
});
