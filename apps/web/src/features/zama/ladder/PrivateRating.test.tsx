// "Your private rating" with the wallet, ladder and relayer faked: join, reveal, and Share 🔒 on the
// current rating handle.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { LADDER, m } = vi.hoisted(() => ({
  LADDER: '0x00000000000000000000000000000000000000d8',
  m: { restore: vi.fn(), connect: vi.fn(), decrypt: vi.fn() },
}));
vi.mock('@/lib/zama/config', async (orig) => {
  const real = await orig<typeof import('@/lib/zama/config')>();
  return { ...real, zamaConfig: { ...real.zamaConfig, enabled: true, chainId: 11155111, contracts: { ...real.zamaConfig.contracts, ladder: LADDER } } };
});
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), restoreEvmWallet: m.restore, connectEvmWallet: m.connect }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: vi.fn(async () => ({})) }));
vi.mock('@/lib/zama/fhe', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/fhe')>()), userDecryptUint: m.decrypt }));

import type { AclApi } from '@/features/zama/disclosure/disclosure';
import type { LadderApi } from './ladder';
import { PrivateRating } from './PrivateRating';

const ME = '0x1111111111111111111111111111111111111111';
const VIEWER = '0x2222222222222222222222222222222222222222';
const ZERO = `0x${'0'.repeat(64)}` as const;
const HANDLE = `0x${'ab'.repeat(32)}` as const;
const conn = { address: ME, chainId: 11155111, signer: {}, provider: {}, eip1193: {} };

function fakeLadder(joined: boolean) {
  const state = { joined };
  const api: LadderApi = {
    me: vi.fn(async () => ({ registered: state.joined, tier: 1, tierPending: false, matches: 0, ratingHandle: state.joined ? HANDLE : ZERO, tierHandle: ZERO })),
    register: vi.fn(async () => {
      state.joined = true;
      return '0xtx';
    }),
    revealTier: vi.fn(async () => '0xtx'),
  };
  return api;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.restore.mockResolvedValue(conn);
  m.connect.mockResolvedValue(conn);
});

describe('PrivateRating', () => {
  it('joins the private ladder', async () => {
    const api = fakeLadder(false);
    render(<PrivateRating api={api} />);
    await userEvent.click(await screen.findByTestId('zama-rating-join'));
    expect(api.register).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('zama-rating-value')).toHaveTextContent('••••');
    expect(screen.getByText('Silver (public)')).toBeInTheDocument();
  });

  it('reveals the rating with a user decrypt', async () => {
    m.decrypt.mockResolvedValue(1234n);
    render(<PrivateRating api={fakeLadder(true)} />);
    await userEvent.click(await screen.findByTestId('zama-rating-reveal'));
    expect(await screen.findByTestId('zama-rating-value')).toHaveTextContent('1234');
    expect(m.decrypt).toHaveBeenCalledWith({}, {}, { handle: HANDLE, contractAddress: LADDER });
  });

  it('shares the current rating handle with one address', async () => {
    const acl: AclApi = { canRead: vi.fn(async () => false), grant: vi.fn(async () => '0xtx') };
    render(<PrivateRating api={fakeLadder(true)} aclApi={acl} />);
    await userEvent.click(await screen.findByTestId('zama-share-open'));
    await userEvent.type(screen.getByTestId('zama-share-address'), VIEWER);
    await userEvent.click(screen.getByTestId('zama-share-next'));
    await userEvent.click(screen.getByTestId('zama-share-confirm'));
    expect(acl.grant).toHaveBeenCalledWith(HANDLE, VIEWER);
    expect((await screen.findByTestId('zama-share-link') as HTMLInputElement).value).toContain(`c=${LADDER}`);
  });
});
