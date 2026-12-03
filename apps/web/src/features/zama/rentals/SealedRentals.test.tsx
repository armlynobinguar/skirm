// Rentals in cSKIRM mode (NEAR off, Zama on) with the chain, wallet and relayer faked: the owner's
// price is encrypted before it is posted, the renter's amount too, a short payment grants no pass,
// and a confirmed rental becomes a pass through the api. With both flags off nothing renders.
import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { CREDITS, RENTALS, ME, m, zama } = vi.hoisted(() => ({
  CREDITS: '0x00000000000000000000000000000000000000c5',
  RENTALS: '0x00000000000000000000000000000000000000e7',
  ME: '0x1111111111111111111111111111111111111111',
  m: { connect: vi.fn(), encrypt: vi.fn(), approve: vi.fn(), publicDecrypt: vi.fn() },
  zama: { enabled: true },
}));

vi.mock('@/lib/zama/config', () => ({
  zamaConfig: {
    get enabled() {
      return zama.enabled;
    },
    chainId: 11155111,
    rpcUrl: 'http://127.0.0.1:1',
    explorerUrl: 'https://sepolia.etherscan.io',
    contracts: { credits: CREDITS, match: null, fog: null, auction: null, rentals: RENTALS },
  },
}));
vi.mock('@/lib/zama/wallet', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/wallet')>()), connectEvmWallet: m.connect }));
vi.mock('@/lib/zama/relayer', () => ({ getFhevmInstance: vi.fn(async () => ({})) }));
vi.mock('@/lib/zama/fhe', async (orig) => ({ ...(await orig<typeof import('@/lib/zama/fhe')>()), encryptU64: m.encrypt, publicDecrypt: m.publicDecrypt }));
vi.mock('@/features/zama/stakes/stakes', async (orig) => ({ ...(await orig<typeof import('@/features/zama/stakes/stakes')>()), approveOperator: m.approve }));

import { ApiError } from '@/lib/api/errors';
import type { MyRentalOffer, RentalPass } from '@/lib/api/types';
import type { SealedRentalOffer } from '@/lib/api/zamaTypes';
import { config } from '@/lib/config';
import { renderWithProviders } from '@/test/render';
import { RentOut } from '@/features/agents/RentOut';
import { RentShelf } from '@/features/play/RentShelf';
import { RentOutSealed } from './RentOutSealed';
import { RentShelfSealed } from './RentShelfSealed';
import { rentalAgentRef, type RentalsApi } from './rentals';

const H = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as `0x${string}`;
const UNIT = 1_000_000n;
const ENC = { handle: H(7), inputProof: '0xbeef' as `0x${string}` };

const OFFER: SealedRentalOffer = { offerId: 'rof_1', chainOfferId: '3', agentId: 'agt_x', name: 'Rook II', role: 'Builder', vision: 3, comms: 2, tier: 'standard', ownerHandle: 'kai' };
const PASS: RentalPass = { rentalId: 'rnt_1', offerId: 'rof_1', agentId: 'agt_x', agent: { name: 'Rook II', role: 'Builder', vision: 3, comms: 2, tier: 'standard', ownerHandle: 'kai' }, priceYocto: '0', matchId: null, createdAt: '2026-12-01T00:00:00.000Z' };

/** AgentRentals fake: offer 3, pass 9, the ok handle H(5), the confirm tx H(3). */
function chain() {
  return {
    postOffer: vi.fn(async () => ({ offerId: 3n, txHash: H(1) })),
    withdrawOffer: vi.fn(async () => H(2)),
    rent: vi.fn(async () => 9n),
    okHandle: vi.fn(async () => H(5)),
    confirm: vi.fn(async () => H(3)),
  } satisfies RentalsApi;
}

const baseApi = (over: Record<string, unknown> = {}) => ({
  me: async () => ({ account: { id: 'acc_me' } }) as never,
  evmLink: async () => ({ address: ME }),
  linkEvm: async () => ({ address: ME }),
  ...over,
});

beforeEach(() => {
  zama.enabled = true;
  config.near.enabled = false;
  localStorage.clear();
  m.connect.mockResolvedValue({ address: ME, chainId: 11155111, eip1193: {}, provider: {}, signer: { signMessage: vi.fn() } });
  m.encrypt.mockResolvedValue(ENC);
  m.approve.mockResolvedValue(true);
  m.publicDecrypt.mockResolvedValue({ values: [true], abiEncodedClearValues: H(1), decryptionProof: '0x01' });
});
afterEach(() => vi.clearAllMocks());

describe('flags', () => {
  it('renders nothing (and calls nothing) with NEAR and Zama both off', () => {
    zama.enabled = false;
    const { api, container } = renderWithProviders(
      <>
        <RentOut agentId="agt_1" agentName="Ace" linked={false} />
        <RentShelf passes={[]} picked={[]} onToggle={() => {}} nearId={null} />
      </>,
      { handle: 'ada' },
    );
    expect(container.querySelector('[data-testid="agent-rent-out"]')).toBeNull();
    expect(container.querySelector('[data-testid="s04-rent"]')).toBeNull();
    expect(api.myRentals).not.toHaveBeenCalled();
    expect(api.sealedRentalOffers).not.toHaveBeenCalled();
  });

  it('shows the cSKIRM mode with NEAR off and Zama on', async () => {
    renderWithProviders(
      <>
        <RentOut agentId="agt_1" agentName="Ace" linked={false} />
        <RentShelf passes={[]} picked={[]} onToggle={() => {}} nearId={null} />
      </>,
      { handle: 'ada', api: baseApi({ myRentals: async () => ({ offers: [], passes: [] }), sealedRentalOffers: async () => ({ contract: RENTALS, offers: [OFFER] }) }) },
    );
    expect(await screen.findByTestId('agent-rent-offer')).toHaveTextContent('Offer for rent 🔒');
    expect(await screen.findByTestId('s04-rent-rof_1')).toHaveTextContent('Rent 🔒 for one match');
    expect(screen.getByText(/prices sealed/)).toBeInTheDocument();
  });
});

describe('RentOutSealed', () => {
  it('encrypts the price, posts the offer and registers its transaction', async () => {
    const c = chain();
    const { user, api } = renderWithProviders(<RentOutSealed agentId="agt_1" agentName="Ace" api={c} />, {
      handle: 'ada',
      api: baseApi({ myRentals: async () => ({ offers: [], passes: [] }), registerSealedRentalOffer: async () => ({ offer: { offerId: 'rof_9', agentId: 'agt_1', chainOfferId: '3', active: true } }) }),
    });
    expect(await screen.findByTestId('agent-rent-state')).toHaveTextContent('Not offered');
    await user.type(screen.getByTestId('agent-rent-price'), '25');
    await user.click(screen.getByTestId('agent-rent-offer'));
    await waitFor(() => expect(api.registerSealedRentalOffer).toHaveBeenCalledWith({ agentId: 'agt_1', txHash: H(1) }));
    // The price left the tab encrypted for AgentRentals and this wallet; the chain got the ciphertext.
    expect(m.encrypt).toHaveBeenCalledWith({}, RENTALS, ME, 25n * UNIT);
    expect(c.postOffer).toHaveBeenCalledWith(rentalAgentRef('agt_1'), ENC);
    expect(c.withdrawOffer).not.toHaveBeenCalled();
  });

  it('shows a sealed price and withdraws on chain before ending the offer', async () => {
    const c = chain();
    const mine: MyRentalOffer = { offerId: 'rof_9', agentId: 'agt_1', priceYocto: '0', active: true, chainOfferId: '3' };
    const { user, api } = renderWithProviders(<RentOutSealed agentId="agt_1" agentName="Ace" api={c} />, {
      handle: 'ada',
      api: baseApi({ myRentals: async () => ({ offers: [mine], passes: [] }), setRentalOffer: async () => ({ offer: null }) }),
    });
    await waitFor(() => expect(screen.getByTestId('agent-rent-state')).toHaveTextContent('Price sealed'));
    await user.click(screen.getByTestId('agent-rent-stop'));
    await waitFor(() => expect(api.setRentalOffer).toHaveBeenCalledWith('agt_1', null));
    expect(c.withdrawOffer).toHaveBeenCalledWith(3n);
  });
});

describe('RentShelfSealed', () => {
  it('pays an encrypted amount, confirms the outcome and records the pass', async () => {
    const c = chain();
    const { user, api } = renderWithProviders(<RentShelfSealed passes={[]} picked={[]} onToggle={() => {}} api={c} claimWaitMs={0} />, {
      handle: 'ada',
      api: baseApi({
        sealedRentalOffers: async () => ({ contract: RENTALS, offers: [OFFER] }),
        claimSealedRental: async () => ({ passes: [{ rentalId: 'rnt_1', offerId: 'rof_1', agentId: 'agt_x', passId: '9', matchId: null, createdAt: '' }] }),
      }),
    });
    await user.type(await screen.findByTestId('s04-rent-amount-rof_1'), '30');
    await user.click(screen.getByTestId('s04-rent-rof_1'));
    await waitFor(() => expect(api.claimSealedRental).toHaveBeenCalledWith(H(3)));
    expect(m.approve).toHaveBeenCalled();
    expect(m.encrypt).toHaveBeenCalledWith({}, RENTALS, ME, 30n * UNIT);
    expect(c.rent).toHaveBeenCalledWith(3n, ENC);
    expect(m.publicDecrypt).toHaveBeenCalledWith({}, [H(5)]);
    expect(c.confirm).toHaveBeenCalledWith(9n, H(1), '0x01');
  });

  it('records no pass when the payment was below the sealed price', async () => {
    m.publicDecrypt.mockResolvedValue({ values: [false], abiEncodedClearValues: H(0), decryptionProof: '0x01' });
    const c = chain();
    const { user, api } = renderWithProviders(<RentShelfSealed passes={[]} picked={[]} onToggle={() => {}} api={c} claimWaitMs={0} />, {
      handle: 'ada',
      api: baseApi({ sealedRentalOffers: async () => ({ contract: RENTALS, offers: [OFFER] }) }),
    });
    await user.type(await screen.findByTestId('s04-rent-amount-rof_1'), '1');
    await user.click(screen.getByTestId('s04-rent-rof_1'));
    expect(await screen.findByText('Below the sealed price')).toBeInTheDocument();
    expect(c.confirm).toHaveBeenCalled();
    expect(api.claimSealedRental).not.toHaveBeenCalled();
  });

  it('re-sends a confirmed rental the api missed instead of paying again', async () => {
    const c = chain();
    let calls = 0;
    const { user, api } = renderWithProviders(<RentShelfSealed passes={[]} picked={[]} onToggle={() => {}} api={c} claimWaitMs={0} />, {
      handle: 'ada',
      api: baseApi({
        sealedRentalOffers: async () => ({ contract: RENTALS, offers: [OFFER] }),
        claimSealedRental: async () => {
          calls++;
          if (calls === 1) throw new ApiError(503, 'chain_unavailable', 'Sepolia RPC is unavailable, try again');
          return { passes: [] };
        },
      }),
    });
    await user.type(await screen.findByTestId('s04-rent-amount-rof_1'), '30');
    await user.click(screen.getByTestId('s04-rent-rof_1'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sepolia RPC is unavailable');
    await user.click(screen.getByTestId('s04-rent-rof_1'));
    await waitFor(() => expect(api.claimSealedRental).toHaveBeenCalledTimes(2));
    expect(api.claimSealedRental).toHaveBeenLastCalledWith(H(3));
    expect(c.rent).toHaveBeenCalledTimes(1);
  });

  it('lists the passes it holds like the NEAR shelf', async () => {
    renderWithProviders(<RentShelfSealed passes={[PASS]} picked={[]} onToggle={() => {}} />, {
      handle: 'ada',
      api: baseApi({ sealedRentalOffers: async () => ({ contract: RENTALS, offers: [] }) }),
    });
    expect(await screen.findByTestId('s04-rented-agt_x')).toHaveTextContent('Rook II');
  });
});
