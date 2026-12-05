import { sepolia } from '@skirm/fhevm/generated';
import { AgentRentalsAbi } from '@skirm/fhevm/generated';
import { Interface } from 'ethers';
import { describe, expect, it } from 'vitest';
import {
  RentalCheckError,
  checkPostedOffer,
  checkRentedPasses,
  createRentalsReader,
  parseRentalLogs,
  rentalAgentRef,
  rentalPassKey,
  rentalsAddress,
  type ChainRentalOffer,
  type ChainRentalPass,
  type RentalTxEvents,
  type RentalsReader,
} from '../src/zama/rentals';

const CONTRACT = '0x00000000000000000000000000000000000a9e17';
const OWNER = '0x0e0e000000000000000000000000000000000001';
const RENTER = '0xbeef000000000000000000000000000000000002';
const REF = rentalAgentRef('agt_1').toLowerCase();

function fake(opts: { tx?: Record<string, RentalTxEvents>; offers?: Record<string, ChainRentalOffer>; passes?: Record<string, ChainRentalPass> }): RentalsReader {
  return {
    address: CONTRACT,
    async txEvents(hash) {
      return opts.tx?.[hash] ?? { status: 'missing', offersPosted: [], rented: [] };
    },
    async getOffer(id) {
      return opts.offers?.[id.toString()] ?? { owner: '0x0000000000000000000000000000000000000000', agentRef: '0x' + '0'.repeat(64), active: false, rentals: 0 };
    },
    async getPass(id) {
      return opts.passes?.[id.toString()] ?? { offerId: 0n, renter: '0x0000000000000000000000000000000000000000', status: 'none' };
    },
  };
}

const ok = (e: Partial<RentalTxEvents>): RentalTxEvents => ({ status: 'ok', offersPosted: [], rented: [], ...e });

describe('sealed rentals: config', () => {
  it('is off without ZAMA_ENABLED, and until AgentRentals is deployed or overridden', () => {
    expect(createRentalsReader({ ZAMA_RENTALS_ADDRESS: CONTRACT })).toBeNull();
    expect(rentalsAddress({})).toBe(sepolia.contracts.AgentRentals);
    expect(rentalsAddress({ ZAMA_RENTALS_ADDRESS: 'nope' })).toBe(sepolia.contracts.AgentRentals);
    const r = createRentalsReader({ ZAMA_ENABLED: '1', ZAMA_RENTALS_ADDRESS: CONTRACT.toUpperCase().replace('0X', '0x') });
    expect(r?.address).toBe(CONTRACT);
  });

  it('keys a pass by contract and pass id', () => {
    expect(rentalPassKey('0xABC', 7n)).toBe('zama-rental:0xabc:7');
  });
});

describe('parseRentalLogs', () => {
  it("keeps only this contract's OfferPosted and Rented events", () => {
    const iface = new Interface(AgentRentalsAbi);
    const posted = iface.encodeEventLog('OfferPosted', [3n, OWNER, REF, '0x' + '1'.repeat(64)]);
    const rented = iface.encodeEventLog('Rented', [9n, 3n, RENTER]);
    const out = parseRentalLogs(CONTRACT, [
      { address: CONTRACT, ...posted },
      { address: CONTRACT.toUpperCase().replace('0X', '0x'), ...rented },
      { address: '0x0000000000000000000000000000000000000001', ...rented },
      { address: CONTRACT, topics: ['0x' + '2'.repeat(64)], data: '0x' },
    ]);
    expect(out.offersPosted).toEqual([{ offerId: 3n, owner: OWNER, agentRef: REF }]);
    expect(out.rented).toEqual([{ passId: 9n, offerId: 3n, renter: RENTER }]);
  });
});

describe('checkPostedOffer', () => {
  const offer = { owner: OWNER, agentRef: REF, active: true, rentals: 0 };
  const reader = fake({
    tx: {
      '0xgood': ok({ offersPosted: [{ offerId: 3n, owner: OWNER, agentRef: REF }] }),
      '0xfail': { status: 'failed', offersPosted: [], rented: [] },
      '0xother': ok({ offersPosted: [{ offerId: 4n, owner: OWNER, agentRef: rentalAgentRef('agt_2').toLowerCase() }] }),
      '0xgone': ok({ offersPosted: [{ offerId: 5n, owner: OWNER, agentRef: REF }] }),
    },
    offers: { '3': offer, '5': { ...offer, active: false } },
  });
  const check = (txHash: string, ownerAddress = OWNER) => checkPostedOffer(reader, { txHash, ownerAddress, agentId: 'agt_1' });

  it('returns the offer id of a matching, active offer', async () => {
    expect(await check('0xgood', OWNER.toUpperCase().replace('0X', '0x'))).toBe(3n);
  });

  it.each([
    ['0xmissing', OWNER, 'tx_pending'],
    ['0xfail', OWNER, 'tx_failed'],
    ['0xother', OWNER, 'no_offer'],
    ['0xgood', RENTER, 'wrong_owner'],
    ['0xgone', OWNER, 'offer_inactive'],
  ])('refuses %s from %s: %s', async (tx, who, code) => {
    await expect(check(tx, who)).rejects.toMatchObject({ code });
    await expect(check(tx, who)).rejects.toBeInstanceOf(RentalCheckError);
  });
});

describe('checkRentedPasses', () => {
  const reader = fake({
    tx: {
      '0xrented': ok({ rented: [{ passId: 9n, offerId: 3n, renter: RENTER }] }),
      '0xforeign': ok({ rented: [{ passId: 10n, offerId: 3n, renter: OWNER }] }),
      '0xnone': ok({}),
      '0xstale': ok({ rented: [{ passId: 11n, offerId: 3n, renter: RENTER }] }),
    },
    passes: { '9': { offerId: 3n, renter: RENTER, status: 'granted' }, '11': { offerId: 3n, renter: RENTER, status: 'refused' } },
  });

  it("returns the caller's granted passes", async () => {
    expect(await checkRentedPasses(reader, { txHash: '0xrented', renterAddress: RENTER })).toEqual([{ passId: 9n, offerId: 3n }]);
  });

  it.each([
    ['0xmissing', 'tx_pending'],
    ['0xforeign', 'wrong_renter'],
    ['0xnone', 'no_rental'],
    ['0xstale', 'no_rental'],
  ])('refuses %s: %s', async (txHash, code) => {
    await expect(checkRentedPasses(reader, { txHash, renterAddress: RENTER })).rejects.toMatchObject({ code });
  });
});
