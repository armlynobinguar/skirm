import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { meFixture } from '@/test/fixtures';
import { renderWithProviders } from '@/test/render';
import type { ChainDrop, DropsApi } from './drops';

const { CONTRACT, USER, SEALED, OPENED } = vi.hoisted(() => ({
  CONTRACT: '0x00000000000000000000000000000000000000dd',
  USER: '0x1111111111111111111111111111111111111111',
  SEALED: `0x${'aa'.repeat(32)}`,
  OPENED: `0x${'bb'.repeat(32)}`,
}));

const m = vi.hoisted(() => ({
  restore: vi.fn(),
  connect: vi.fn(),
  userDecryptUint: vi.fn(),
  publicDecrypt: vi.fn(),
  getFhevmInstance: vi.fn(async () => ({})),
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: { enabled: true, chainId: 11155111, rpcUrl: '', explorerUrl: 'https://sepolia.etherscan.io', contracts: { drops: CONTRACT } },
}));
vi.mock('@/lib/zama/wallet', () => ({ getInjectedProvider: () => null, restoreEvmWallet: m.restore, connectEvmWallet: m.connect, ZamaWalletError: Error }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: m.getFhevmInstance }));
vi.mock('@/lib/zama/fhe', async (orig) => ({
  ...(await orig<typeof import('@/lib/zama/fhe')>()),
  userDecryptUint: m.userDecryptUint,
  publicDecrypt: m.publicDecrypt,
}));

import { DropsShelf } from './DropsShelf';

const conn = () => ({ address: USER, chainId: 11155111, eip1193: { request: vi.fn() }, provider: {}, signer: { signMessage: vi.fn(async () => '0xsig') } });

function chain(drops: ChainDrop[]) {
  const byId = new Map(drops.map((d) => [d.id, d]));
  const calls: string[] = [];
  const api: DropsApi = {
    address: CONTRACT,
    dropsOf: async () => drops.map((d) => d.id),
    get: async (id) => ({ ...byId.get(id)! }),
    rarityHandle: async () => `0x${'02'.repeat(32)}`,
    claimHandles: async () => [`0x${'01'.repeat(32)}`, `0x${'02'.repeat(32)}`],
    claim: async (id) => {
      calls.push(`claim ${id}`);
      byId.get(id)!.status = 'opening';
      return '0xc';
    },
    finalizeClaim: async (id) => {
      calls.push(`finalize ${id}`);
      Object.assign(byId.get(id)!, { status: 'claimed', roll: 250, rarity: 3 });
      return '0xf';
    },
    txs: async () => ({ granted: '0xgrant', claimed: null }),
  };
  return { api, calls };
}

const drop = (id: string, over: Partial<ChainDrop> = {}): ChainDrop => ({ id: id as `0x${string}`, player: USER, grantedAt: 1_764_000_000, status: 'sealed', roll: 0, rarity: 0, ...over });

function setup(c: ReturnType<typeof chain>, api: Record<string, unknown> = {}) {
  return renderWithProviders(<DropsShelf api={c.api} />, {
    handle: 'ada',
    api: {
      me: async () => meFixture({ rank: { ...meFixture().rank, wins: 7 } }),
      zamaDrops: async () => ({ contract: CONTRACT, address: USER, fulfilled: {} }),
      ...api,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.restore.mockResolvedValue(conn());
});

describe('Drops shelf', () => {
  it('shows the odds table, the next milestone and a sealed drop; the copy never offers to buy', async () => {
    setup(chain([drop(SEALED)]));
    expect(await screen.findByTestId(`zama-drop-rarity-${SEALED}`)).toHaveTextContent('Rarity sealed 🔒');
    expect(screen.getByTestId('zama-drops-next')).toHaveTextContent('Next drop in 3 ranked wins.');
    const odds = screen.getByTestId('zama-drops-odds');
    for (const t of ['Common', '62.5%', 'Rare', '25%', 'Epic', '9.4%', 'Legendary', '3.1%']) expect(odds).toHaveTextContent(t);
    const text = screen.getByTestId('zama-drops').textContent!.toLowerCase();
    for (const word of ['buy', 'purchase', 'price', 'credits', 'pay']) expect(text).not.toContain(word);
    expect(screen.getByTestId('zama-who-drops')).toBeInTheDocument();
  });

  it('peeks with a user decrypt that only this tab sees', async () => {
    m.userDecryptUint.mockResolvedValue(2n);
    const c = chain([drop(SEALED)]);
    const { user } = setup(c);
    await user.click(await screen.findByTestId(`zama-drop-peek-${SEALED}`));
    expect(await screen.findByTestId(`zama-drop-rarity-${SEALED}`)).toHaveTextContent('Epic');
    expect(screen.getByTestId(`zama-drop-rarity-${SEALED}`)).toHaveTextContent('only you see this');
    expect(m.userDecryptUint).toHaveBeenCalledWith({}, expect.anything(), { handle: `0x${'02'.repeat(32)}`, contractAddress: CONTRACT });
    expect(c.calls).toEqual([]);
  });

  it('opens a drop: claim, finalize with the proof, then the api grants the item', async () => {
    m.publicDecrypt.mockResolvedValue({ values: [250n, 3n], abiEncodedClearValues: '0xclear', decryptionProof: '0xproof' });
    let fulfilled: Record<string, string> = {};
    const fulfilDrop = vi.fn(async () => {
      fulfilled = { [SEALED]: 'skin_toxic' };
      return { dropId: SEALED, roll: 250, rarity: 3, itemId: 'skin_toxic', already: false, owned: ['skin_toxic'] };
    });
    const zamaDrops = vi.fn(async () => ({ contract: CONTRACT, address: USER, fulfilled }));
    const c = chain([drop(SEALED)]);
    const { user } = setup(c, { fulfilDrop, zamaDrops });
    await user.click(await screen.findByTestId(`zama-drop-open-${SEALED}`));
    await waitFor(() => expect(fulfilDrop).toHaveBeenCalledWith(SEALED));
    expect(c.calls).toEqual([`claim ${SEALED}`, `finalize ${SEALED}`]);
    expect(await screen.findByTestId(`zama-drop-rarity-${SEALED}`)).toHaveTextContent('✅ Legendary');
    await waitFor(() => expect(screen.getByTestId(`zama-drop-item-${SEALED}`)).toHaveTextContent('Got Toxic skin'));
  });

  it('verifies an opened drop: the transactions, the contract and the roll against the table', async () => {
    const c = chain([drop(OPENED, { status: 'claimed', roll: 230, rarity: 2 })]);
    const { user } = setup(c, { zamaDrops: async () => ({ contract: CONTRACT, address: USER, fulfilled: { [OPENED]: 'skin_ember' } }) });
    await user.click(await screen.findByTestId(`zama-drop-verify-${OPENED}`));
    const proof = await screen.findByTestId(`zama-drop-proof-${OPENED}`);
    await waitFor(() => expect(proof.querySelector('a[href="https://sepolia.etherscan.io/tx/0xgrant"]')).not.toBeNull());
    expect(proof.querySelector(`a[href="https://sepolia.etherscan.io/address/${CONTRACT}#code"]`)).not.toBeNull();
    expect(screen.getByTestId(`zama-drop-check-${OPENED}`)).toHaveTextContent('Roll 230 of 0–255 → Epic: matches the odds table ✅');
    expect(screen.getByTestId(`zama-drop-item-${OPENED}`)).toHaveTextContent('Got Ember skin');
  });

  it('asks to link the wallet when drops go to another address, and links it', async () => {
    const linkEvm = vi.fn(async () => ({ address: USER }));
    const { user } = setup(chain([]), { zamaDrops: async () => ({ contract: CONTRACT, address: null, fulfilled: {} }), linkEvm });
    expect(await screen.findByTestId('zama-drops-empty')).toBeInTheDocument();
    await user.click(await screen.findByTestId('zama-drops-link'));
    await waitFor(() => expect(linkEvm).toHaveBeenCalledWith({ address: USER, signature: '0xsig' }));
  });

  it('offers to connect a wallet when none is connected', async () => {
    m.restore.mockResolvedValue(null);
    m.connect.mockResolvedValue(conn());
    const { user } = setup(chain([drop(SEALED)]));
    await user.click(await screen.findByTestId('zama-drops-connect'));
    expect(await screen.findByTestId(`zama-drop-open-${SEALED}`)).toBeInTheDocument();
  });
});
