// /zama/drops (earned cosmetic drops), with CosmeticDrops mocked: an opened drop grants one catalog
// item of its on-chain rarity to its player, once; nothing is charged.
import { DROP_POOL, evmLinkMessage } from '@skirm/shared';
import { dropIdFor, type ChainDrop, type DropsReader } from '@skirm/server';
import { Wallet } from 'ethers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness, type UserClient } from './helpers';

const CONTRACT = '0x00000000000000000000000000000000000d0d05';

/** CosmeticDrops fake: records by id; anything else reads as status none. */
class FakeDrops implements DropsReader {
  readonly address = CONTRACT;
  records = new Map<string, ChainDrop>();
  down = false;
  async getDrop(id: string): Promise<ChainDrop> {
    if (this.down) throw new Error('rpc down');
    return this.records.get(id.toLowerCase()) ?? { player: '0x' + '0'.repeat(40), grantedAt: 0, status: 'none', roll: 0, rarity: 0 };
  }
}

let h: Harness;
let chain: FakeDrops;
let ana: UserClient;
let eve: UserClient;
const anaWallet = Wallet.createRandom();
const eveWallet = Wallet.createRandom();

async function link(user: UserClient, wallet: { address: string; signMessage(m: string): Promise<string> }) {
  const signature = await wallet.signMessage(evmLinkMessage(user.accountId, wallet.address));
  return user.put('/zama/evm-link', { address: wallet.address, signature });
}

beforeAll(async () => {
  chain = new FakeDrops();
  h = await setup({ deps: { drops: chain } });
  ana = await h.as('ana');
  eve = await h.as('eve');
});
afterAll(() => h.close());

describe('/zama/drops', () => {
  it('needs a linked address, and only fulfils a drop that was opened on chain', async () => {
    const id = dropIdFor(ana.accountId, 5).toLowerCase();
    expect((await ana.post(`/zama/drops/${id}/fulfil`)).body.error.code).toBe('evm_link_required');
    await link(ana, anaWallet);
    expect((await ana.post(`/zama/drops/${id}/fulfil`)).status).toBe(404);
    expect((await ana.post('/zama/drops/0x1234/fulfil')).status).toBe(404);
    chain.records.set(id, { player: anaWallet.address.toLowerCase(), grantedAt: 1, status: 'sealed', roll: 0, rarity: 0 });
    const sealed = await ana.post(`/zama/drops/${id}/fulfil`);
    expect(sealed.status).toBe(409);
    expect(sealed.body.error.code).toBe('not_claimed');
  });

  it('grants one item of the claimed rarity, free, once', async () => {
    const id = dropIdFor(ana.accountId, 10).toLowerCase();
    chain.records.set(id, { player: anaWallet.address.toLowerCase(), grantedAt: 1, status: 'claimed', roll: 250, rarity: 3 });
    const before = (await ana.get('/credits')).body;
    const res = await ana.post(`/zama/drops/${id}/fulfil`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ dropId: id, roll: 250, rarity: 3, already: false });
    expect(DROP_POOL[3]).toContain(res.body.itemId);
    expect(res.body.owned).toContain(res.body.itemId);
    expect((await ana.get('/credits')).body).toEqual(before);

    const again = await ana.post(`/zama/drops/${id}/fulfil`);
    expect(again.body).toMatchObject({ itemId: res.body.itemId, already: true });
    expect((await ana.get('/cosmetics')).body.owned).toContain(res.body.itemId);
    expect((await ana.get('/zama/drops')).body).toEqual({
      contract: CONTRACT,
      address: anaWallet.address.toLowerCase(),
      fulfilled: { [id]: res.body.itemId },
    });
  });

  it("refuses someone else's drop and answers 503 while the chain is down", async () => {
    await link(eve, eveWallet);
    const id = dropIdFor(ana.accountId, 10).toLowerCase();
    const res = await eve.post(`/zama/drops/${id}/fulfil`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('not_your_drop');
    chain.down = true;
    expect((await ana.post(`/zama/drops/${id}/fulfil`)).status).toBe(503);
    chain.down = false;
  });
});

describe('/zama/drops when off', () => {
  it('answers 404 drops_disabled', async () => {
    const off = await setup();
    try {
      const u = await off.as('zoe');
      const res = await u.get('/zama/drops');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('drops_disabled');
    } finally {
      await off.close();
    }
  });
});
