// /zama/drip ("Get started on Sepolia"): gating, the linked-address rule, the funded skip and the
// limits (one per account and per address a day, the global daily cap), with the chain mocked.
import { evmLinkMessage } from '@skirm/shared';
import type { DripDeps, DripSender } from '@skirm/server';
import { Wallet } from 'ethers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness, type UserClient } from './helpers';

const AMOUNT = 500_000_000_000_000n;
const DRIPPER = '0x00000000000000000000000000000000000d71b0';

/** The drip's chain, faked: balances by address, every send recorded. */
class FakeSender implements DripSender {
  readonly address = DRIPPER;
  balances = new Map<string, bigint>([[DRIPPER, 10n ** 18n]]);
  sent: { to: string; wei: bigint }[] = [];
  fail = false;
  async balanceOf(address: string) {
    return this.balances.get(address.toLowerCase()) ?? 0n;
  }
  async send(to: string, wei: bigint) {
    if (this.fail) throw new Error('rpc down');
    this.sent.push({ to, wei });
    return { txHash: `0x${String(this.sent.length).padStart(64, '0')}` };
  }
}

async function link(user: UserClient, wallet = Wallet.createRandom()) {
  const signature = await wallet.signMessage(evmLinkMessage(user.accountId, wallet.address));
  const res = await user.put('/zama/evm-link', { address: wallet.address, signature });
  expect(res.status).toBe(200);
  return { wallet, address: wallet.address.toLowerCase(), signature };
}

describe('drip off', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setup();
  });
  afterAll(() => h.close());

  it('reports itself off and refuses to send', async () => {
    const ana = await h.as('ana');
    expect((await ana.get('/zama/drip')).body).toEqual({ enabled: false });
    const res = await ana.post('/zama/drip');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('drip_disabled');
  });

  it('needs a signed-in account', async () => {
    expect((await h.http().get('/zama/drip')).status).toBe(401);
    expect((await h.http().post('/zama/drip')).status).toBe(401);
  });
});

describe('drip on', () => {
  let h: Harness;
  let chain: FakeSender;
  let t = Date.parse('2026-12-01T10:00:00Z');
  const drip = (cap = 3): DripDeps => ({ sender: chain, amountWei: AMOUNT, dailyCap: cap });

  beforeAll(async () => {
    chain = new FakeSender();
    h = await setup({ deps: { drip: drip(3), now: () => new Date(t) } });
  });
  afterAll(() => h.close());

  it('needs a linked EVM address', async () => {
    const ana = await h.as('nolink');
    const res = await ana.post('/zama/drip');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('evm_link_required');
    expect(chain.sent).toHaveLength(0);
  });

  it('sends the drip to the linked address once a day', async () => {
    const ana = await h.as('ana');
    const { address } = await link(ana);
    expect((await ana.get('/zama/drip')).body).toEqual({ enabled: true, amountWei: AMOUNT.toString(), address, nextAt: null });

    const res = await ana.post('/zama/drip');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'sent', address, amountWei: AMOUNT.toString() });
    expect(res.body.txHash).toMatch(/^0x0+1$/);
    expect(chain.sent).toEqual([{ to: address, wei: AMOUNT }]);

    const again = await ana.post('/zama/drip');
    expect(again.status).toBe(429);
    expect(again.body.error.code).toBe('drip_cooldown');
    const retryAt = new Date(t + 24 * 3600_000).toISOString();
    expect(again.body.error.details).toEqual({ retryAt });
    expect((await ana.get('/zama/drip')).body.nextAt).toBe(retryAt);
    expect(chain.sent).toHaveLength(1);
  });

  it('limits the address too: relinking it to another account does not drip twice', async () => {
    const ben = await h.as('ben');
    const first = await link(ben);
    expect((await ben.post('/zama/drip')).status).toBe(200);
    // ben moves to a fresh address; the old one is free, and a new account links it.
    await link(ben);
    const cy = await h.as('cy');
    const sig = await first.wallet.signMessage(evmLinkMessage(cy.accountId, first.wallet.address));
    expect((await cy.put('/zama/evm-link', { address: first.wallet.address, signature: sig })).status).toBe(200);
    const res = await cy.post('/zama/drip');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('drip_cooldown');
  });

  it('skips an address that already holds more than one drip, using no slot', async () => {
    const dee = await h.as('dee');
    const { address } = await link(dee);
    chain.balances.set(address, AMOUNT + 1n);
    const res = await dee.post('/zama/drip');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'funded', address, balanceWei: (AMOUNT + 1n).toString() });
    expect(chain.sent.some((s) => s.to === address)).toBe(false);
    expect((await dee.get('/zama/drip')).body.nextAt).toBeNull();
  });

  it('gives the slot back when the send fails', async () => {
    const eve = await h.as('eve');
    await link(eve);
    chain.fail = true;
    const res = await eve.post('/zama/drip');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('chain_unavailable');
    chain.fail = false;
    expect((await eve.get('/zama/drip')).body.nextAt).toBeNull();
    expect((await eve.post('/zama/drip')).status).toBe(200);
  });

  it('stops at the global daily cap, and opens again a day later', async () => {
    // ana, ben and eve used the cap of 3.
    const fay = await h.as('fay');
    await link(fay);
    const res = await fay.post('/zama/drip');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('drip_daily_cap');
    t += 24 * 3600_000 + 1000;
    expect((await fay.post('/zama/drip')).status).toBe(200);
  });

  it('refuses when the drip wallet runs dry', async () => {
    const gus = await h.as('gus');
    await link(gus);
    chain.balances.set(DRIPPER, AMOUNT);
    const res = await gus.post('/zama/drip');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('drip_empty');
    chain.balances.set(DRIPPER, 10n ** 18n);
  });
});
