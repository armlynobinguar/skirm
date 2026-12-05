// /zama/rentals: agent rentals in cSKIRM with sealed prices, with AgentRentals mocked.
import { evmLinkMessage } from '@skirm/shared';
import { rentalAgentRef, type ChainRentalOffer, type ChainRentalPass, type RentalTxEvents, type RentalsReader } from '@skirm/server';
import { Wallet } from 'ethers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness, type UserClient } from './helpers';

const CONTRACT = '0x00000000000000000000000000000000000a9e17';
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

/** AgentRentals fake: transactions, offers and passes by id; anything else reads as missing/none. */
class FakeRentals implements RentalsReader {
  readonly address = CONTRACT;
  tx = new Map<string, RentalTxEvents>();
  offers = new Map<string, ChainRentalOffer>();
  passes = new Map<string, ChainRentalPass>();
  async txEvents(h: string): Promise<RentalTxEvents> {
    return this.tx.get(h) ?? { status: 'missing', offersPosted: [], rented: [] };
  }
  async getOffer(id: bigint): Promise<ChainRentalOffer> {
    return this.offers.get(id.toString()) ?? { owner: '0x0000000000000000000000000000000000000000', agentRef: '0x', active: false, rentals: 0 };
  }
  async getPass(id: bigint): Promise<ChainRentalPass> {
    return this.passes.get(id.toString()) ?? { offerId: 0n, renter: '0x0000000000000000000000000000000000000000', status: 'none' };
  }
}

let h: Harness;
let chain: FakeRentals;
let owner: UserClient;
let renter: UserClient;
let ownerAgent: string;
const ownerWallet = Wallet.createRandom();
const renterWallet = Wallet.createRandom();
const ownerAddr = ownerWallet.address.toLowerCase();
const renterAddr = renterWallet.address.toLowerCase();

async function link(user: UserClient, wallet: { address: string; signMessage(m: string): Promise<string> }) {
  const signature = await wallet.signMessage(evmLinkMessage(user.accountId, wallet.address));
  return user.put('/zama/evm-link', { address: wallet.address, signature });
}

function postOffer(txHash: string, offerId: bigint, agentId: string, from = ownerAddr) {
  const agentRef = rentalAgentRef(agentId).toLowerCase();
  chain.tx.set(txHash, { status: 'ok', offersPosted: [{ offerId, owner: from, agentRef }], rented: [] });
  chain.offers.set(offerId.toString(), { owner: from, agentRef, active: true, rentals: 0 });
}

function rentOnChain(txHash: string, passId: bigint, offerId: bigint, to = renterAddr) {
  chain.tx.set(txHash, { status: 'ok', offersPosted: [], rented: [{ passId, offerId, renter: to }] });
  chain.passes.set(passId.toString(), { offerId, renter: to, status: 'granted' });
}

beforeAll(async () => {
  chain = new FakeRentals();
  h = await setup({ deps: { sealedRentals: chain } });
  owner = await h.as('olive');
  renter = await h.as('rufus');
  ownerAgent = ((await owner.get('/agents')).body as { id: string }[])[0]!.id;
});
afterAll(() => h.close());

describe('sealed rentals', () => {
  it('is off without the contract', async () => {
    const off = await setup();
    const u = await off.as('nobody');
    expect((await u.get('/zama/rentals')).body.error.code).toBe('rentals_disabled');
    await off.close();
  });

  it('registers an offer posted by the linked owner for its own agent', async () => {
    postOffer(hash(1), 1n, ownerAgent);
    // No EVM link yet.
    expect((await owner.post('/zama/rentals/offers', { agentId: ownerAgent, txHash: hash(1) })).body.error.code).toBe('evm_link_required');
    expect((await link(owner, ownerWallet)).status).toBe(200);
    expect((await link(renter, renterWallet)).status).toBe(200);
    // Somebody else's agent, an unmined tx, a tx for another agent.
    expect((await renter.post('/zama/rentals/offers', { agentId: ownerAgent, txHash: hash(1) })).status).toBe(404);
    expect((await owner.post('/zama/rentals/offers', { agentId: ownerAgent, txHash: hash(99) })).body.error.code).toBe('tx_pending');
    postOffer(hash(2), 2n, 'agt_00000000000000000000000000');
    expect((await owner.post('/zama/rentals/offers', { agentId: ownerAgent, txHash: hash(2) })).body.error.code).toBe('no_offer');

    const res = await owner.post('/zama/rentals/offers', { agentId: ownerAgent, txHash: hash(1) });
    expect(res.status).toBe(201);
    expect(res.body.offer).toMatchObject({ agentId: ownerAgent, chainOfferId: '1', active: true });
    const mine = (await owner.get('/rentals/mine')).body.offers;
    expect(mine).toEqual([expect.objectContaining({ agentId: ownerAgent, chainOfferId: '1', active: true })]);

    // Renters see it without a price; the owner does not see its own; the NEAR list leaves it out.
    const listed = (await renter.get('/zama/rentals')).body;
    expect(listed.contract).toBe(CONTRACT);
    expect(listed.offers).toEqual([expect.objectContaining({ agentId: ownerAgent, chainOfferId: '1', ownerHandle: 'olive' })]);
    expect(listed.offers[0]).not.toHaveProperty('priceYocto');
    expect((await owner.get('/zama/rentals')).body.offers).toEqual([]);
    expect(((await renter.get('/rentals')).body as { agentId: string }[]).some((o) => o.agentId === ownerAgent)).toBe(false);
    // A sealed offer cannot be paid through the NEAR / credits route (its price there is 0).
    const offerId = mine[0].offerId;
    expect((await renter.post(`/rentals/${offerId}`, { credits: true, key: 'k1' })).body.error.code).toBe('sealed_offer');
  });

  it('grants a one-match pass for a verified Rented event, once', async () => {
    rentOnChain(hash(10), 5n, 1n);
    const res = await renter.post('/zama/rentals/passes', { txHash: hash(10) });
    expect(res.status).toBe(200);
    expect(res.body.passes).toEqual([expect.objectContaining({ agentId: ownerAgent, passId: '5', matchId: null })]);
    // A retry gives the same pass, and the pass shows up in the crew picker's list.
    const again = await renter.post('/zama/rentals/passes', { txHash: hash(10) });
    expect(again.body.passes[0].rentalId).toBe(res.body.passes[0].rentalId);
    const passes = (await renter.get('/rentals/mine')).body.passes;
    expect(passes).toEqual([expect.objectContaining({ agentId: ownerAgent, priceYocto: '0', agent: expect.objectContaining({ ownerHandle: 'olive' }) })]);
  });

  it("refuses another address's rental, a refused rental and an unlisted offer", async () => {
    rentOnChain(hash(11), 6n, 1n, ownerAddr);
    expect((await renter.post('/zama/rentals/passes', { txHash: hash(11) })).body.error.code).toBe('wrong_renter');
    rentOnChain(hash(12), 7n, 1n);
    chain.passes.set('7', { offerId: 1n, renter: renterAddr, status: 'refused' });
    expect((await renter.post('/zama/rentals/passes', { txHash: hash(12) })).body.error.code).toBe('no_rental');
    rentOnChain(hash(13), 8n, 42n);
    expect((await renter.post('/zama/rentals/passes', { txHash: hash(13) })).body.error.code).toBe('unknown_offer');
    chain.tx.set(hash(14), { status: 'failed', offersPosted: [], rented: [] });
    expect((await renter.post('/zama/rentals/passes', { txHash: hash(14) })).body.error.code).toBe('tx_failed');
    expect((await renter.post('/zama/rentals/passes', { txHash: 'nope' })).status).toBe(400);
  });

  it('honours a rental paid before the owner withdrew the offer', async () => {
    expect((await owner.put(`/agents/${ownerAgent}/rental`, { priceYocto: null })).status).toBe(200);
    expect((await renter.get('/zama/rentals')).body.offers).toEqual([]);
    rentOnChain(hash(20), 9n, 1n);
    expect((await renter.post('/zama/rentals/passes', { txHash: hash(20) })).body.passes).toHaveLength(1);
  });
});
