// "My rank" with the chain, wallet and relayer faked: each ladder state (not registered, registered
// with no tier yet, tier pending, revealed), a rating revealed only by the player's own user
// decryption, and a pending tier submitted with the KMS proof.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { m } = vi.hoisted(() => ({
  m: { connect: vi.fn(), userDecryptUint: vi.fn(), publicDecrypt: vi.fn() },
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, rpcUrl: 'http://127.0.0.1:1', explorerUrl: 'https://sepolia.etherscan.io', contracts: { credits: null, match: null, fog: null, auction: null, ladder: null } },
}));
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), connectEvmWallet: m.connect, restoreEvmWallet: vi.fn(async () => null) }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: vi.fn(async () => ({ relayer: true })) }));
vi.mock('@/lib/zama/fhe', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/fhe')>()), userDecryptUint: m.userDecryptUint, publicDecrypt: m.publicDecrypt }));

import type { LadderApi, MyLadder } from './ladder';
import { MyRank } from './MyRank';

const ME = '0x1111111111111111111111111111111111111111';
const CONTRACT = '0x00000000000000000000000000000000000000a8';
const H = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as `0x${string}`;
const SIGNER = { signer: true };

function fakeApi(me: Partial<MyLadder>) {
  const state = {
    me: { registered: false, tier: 0, tierPending: false, matches: 0, ratingHandle: H(0), tierHandle: H(0), ...me } as MyLadder,
  };
  const api: LadderApi = {
    me: vi.fn(async () => state.me),
    register: vi.fn(async () => {
      state.me = { ...state.me, registered: true, tier: 1, ratingHandle: H(0x5a) };
      return H(0x4e9);
    }),
    revealTier: vi.fn(async () => {
      state.me = { ...state.me, tier: 2, tierPending: false };
      return H(0x7e4);
    }),
  };
  return { state, api };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.connect.mockResolvedValue({ address: ME, chainId: 11155111, eip1193: { request: vi.fn() }, provider: {}, signer: SIGNER });
});

describe('MyRank', () => {
  it('asks for a wallet when none is connected', async () => {
    const { api } = fakeApi({});
    render(<MyRank api={api} contract={CONTRACT} address={null} />);
    expect(screen.getByTestId('zama-rank-connect')).toBeInTheDocument();
    expect(api.me).not.toHaveBeenCalled();
  });

  it('offers to join when the wallet is not registered, then shows the new record', async () => {
    const { api } = fakeApi({});
    render(<MyRank api={api} contract={CONTRACT} address={ME} />);
    expect(await screen.findByTestId('zama-rank-unregistered')).toHaveTextContent('You are not on the private ladder yet');
    expect(screen.queryByTestId('zama-rank-rating')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('zama-rank-join'));
    await waitFor(() => expect(api.register).toHaveBeenCalled());
    expect(await screen.findByTestId('zama-rank-tier')).toHaveTextContent('Silver (starting tier: your first rated match sets it)');
    expect(screen.getByRole('link', { name: /Transaction/ })).toHaveAttribute('href', `https://sepolia.etherscan.io/tx/${H(0x4e9)}`);
  });

  it('registered with no tier yet: the starting tier, no matches, rating sealed until the player reveals it', async () => {
    const { api } = fakeApi({ registered: true, tier: 1, ratingHandle: H(0x5a) });
    render(<MyRank api={api} contract={CONTRACT} address={ME} />);
    expect(await screen.findByTestId('zama-rank-tier')).toHaveTextContent('Silver (starting tier');
    expect(screen.getByTestId('zama-rank-matches')).toHaveTextContent('No matches yet');
    expect(screen.getByTestId('zama-rank-rating')).toHaveTextContent('🔒 sealed');
    expect(screen.queryByTestId('zama-rank-reveal-tier')).not.toBeInTheDocument();
    expect(screen.getByTestId('zama-rank-privacy')).toHaveTextContent('Nobody else can read your exact rating: not other players, not skirm');
    expect(screen.getByTestId('zama-who-ladder')).toBeInTheDocument();

    m.userDecryptUint.mockResolvedValue(1203n);
    await userEvent.click(screen.getByTestId('zama-rank-reveal-rating'));
    expect(await screen.findByTestId('zama-rank-rating')).toHaveTextContent('1203only you can see this');
    // A user decryption of the player's own handle, signed by the player's wallet.
    expect(m.userDecryptUint).toHaveBeenCalledWith({ relayer: true }, SIGNER, { handle: H(0x5a), contractAddress: CONTRACT });
    expect(m.publicDecrypt).not.toHaveBeenCalled();
  });

  it('tier pending: shows the last tier and submits the new one with the KMS proof', async () => {
    const { api } = fakeApi({ registered: true, tier: 1, tierPending: true, matches: 3, ratingHandle: H(0x5b), tierHandle: H(0x71) });
    render(<MyRank api={api} contract={CONTRACT} address={ME} />);
    expect(await screen.findByTestId('zama-rank-tier')).toHaveTextContent('Silver · a new tier is waiting');
    expect(screen.getByTestId('zama-rank-matches')).toHaveTextContent('3 matches');

    m.publicDecrypt.mockResolvedValue({ values: [2n], abiEncodedClearValues: '0xc1ea', decryptionProof: '0xbeef' });
    await userEvent.click(screen.getByTestId('zama-rank-reveal-tier'));
    await waitFor(() => expect(api.revealTier).toHaveBeenCalledWith(ME.toLowerCase(), '0xc1ea', '0xbeef'));
    expect(m.publicDecrypt).toHaveBeenCalledWith({ relayer: true }, [H(0x71)]);
    expect(await screen.findByTestId('zama-rank-tier')).toHaveTextContent('✅ Gold');
    expect(screen.queryByTestId('zama-rank-reveal-tier')).not.toBeInTheDocument();
  });

  it('skips the reveal when someone already submitted the tier', async () => {
    const { state, api } = fakeApi({ registered: true, tier: 1, tierPending: true, matches: 1, ratingHandle: H(0x5b), tierHandle: H(0x71) });
    render(<MyRank api={api} contract={CONTRACT} address={ME} />);
    await screen.findByTestId('zama-rank-reveal-tier');
    state.me = { ...state.me, tier: 2, tierPending: false };
    await userEvent.click(screen.getByTestId('zama-rank-reveal-tier'));
    expect(await screen.findByTestId('zama-rank-tier')).toHaveTextContent('✅ Gold');
    expect(m.publicDecrypt).not.toHaveBeenCalled();
    expect(api.revealTier).not.toHaveBeenCalled();
  });

  it('revealed: shows the public tier and the match count', async () => {
    const { api } = fakeApi({ registered: true, tier: 4, matches: 1, ratingHandle: H(0x5c), tierHandle: H(0x72) });
    render(<MyRank api={api} contract={CONTRACT} address={ME} />);
    expect(await screen.findByTestId('zama-rank-tier')).toHaveTextContent('✅ Diamond');
    expect(screen.getByTestId('zama-rank-matches')).toHaveTextContent('1 match');
    expect(screen.queryByTestId('zama-rank-reveal-tier')).not.toBeInTheDocument();
  });

  it('shows a wallet rejection as an error', async () => {
    const { api } = fakeApi({ registered: true, tier: 1, ratingHandle: H(0x5a) });
    render(<MyRank api={api} contract={CONTRACT} address={ME} />);
    m.userDecryptUint.mockRejectedValue({ code: 4001 });
    await userEvent.click(await screen.findByTestId('zama-rank-reveal-rating'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The request was rejected in the wallet.');
    expect(screen.getByTestId('zama-rank-rating')).toHaveTextContent('🔒 sealed');
  });
});
