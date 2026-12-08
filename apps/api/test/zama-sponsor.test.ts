// /zama/sponsor and /zama/sponsor/relay (EIP-7702 gas sponsorship), with the real GasSponsor guards
// over a faked chain: nothing is sent anywhere.
import { ConfidentialSkirmCreditsAbi, sepolia } from '@skirm/fhevm/generated';
import { evmLinkMessage } from '@skirm/shared';
import {
  DEFAULT_SPONSOR_LIMITS,
  GasSponsor,
  OperatorQueue,
  SPONSORED_CALL_TYPES,
  SPONSOR_DOMAIN,
  SponsorAllowlist,
  SponsorLimiter,
  type SponsorChain,
} from '@skirm/server';
import { Interface, Wallet, getAddress, type TransactionRequest } from 'ethers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness, type UserClient } from './helpers';

const DELEGATE = getAddress('0x' + 'de'.repeat(20));
const CREDITS = sepolia.contracts.ConfidentialSkirmCredits!;
const claim = new Interface(ConfidentialSkirmCreditsAbi).encodeFunctionData('claimFaucet');

const sent: TransactionRequest[] = [];
const chain: SponsorChain = {
  sponsorAddress: '0x' + '11'.repeat(20),
  getCode: async () => '0x',
  getTransactionCount: async () => 0,
  getStorageAt: async () => '0x' + '0'.repeat(64),
  maxFeePerGas: async () => 1_000_000_000n,
  estimateGas: async () => 300_000n,
  send: async (tx) => {
    sent.push(tx);
    return { hash: '0x' + String(sent.length).padStart(64, '0') };
  },
};

let h: Harness;
let off: Harness;
let player: UserClient;
let unlinked: UserClient;
const wallet = Wallet.createRandom();

async function signed(nowSec: number) {
  const deadline = nowSec + 300;
  const signature = await wallet.signTypedData(
    { ...SPONSOR_DOMAIN, chainId: sepolia.chainId, verifyingContract: wallet.address },
    SPONSORED_CALL_TYPES,
    { target: CREDITS, data: claim, nonce: 0n, deadline },
  );
  const a = await wallet.authorize({ address: DELEGATE, chainId: BigInt(sepolia.chainId), nonce: 0n });
  return {
    target: CREDITS,
    data: claim,
    deadline,
    signature,
    authorization: { address: a.address, chainId: a.chainId.toString(), nonce: a.nonce.toString(), r: a.signature.r, s: a.signature.s, yParity: a.signature.yParity },
  };
}

beforeAll(async () => {
  const sponsor = new GasSponsor(
    { rpcUrl: 'http://rpc.invalid', chainId: sepolia.chainId, delegate: DELEGATE, limits: { ...DEFAULT_SPONSOR_LIMITS } },
    chain,
    new SponsorAllowlist(),
    new SponsorLimiter(5, 500),
    new OperatorQueue(),
    { info: () => undefined, warn: () => undefined },
  );
  h = await setup({ deps: { sponsor } });
  off = await setup();
  player = await h.as('sponsored');
  unlinked = await h.as('unlinked');
  const signature = await wallet.signMessage(evmLinkMessage(player.accountId, wallet.address));
  expect((await player.put('/zama/evm-link', { address: wallet.address, signature })).status).toBe(200);
});
afterAll(async () => {
  await h.close();
  await off.close();
});

describe('/zama/sponsor', () => {
  it('says it is off when the server has no sponsor', async () => {
    const u = await off.as('nobody');
    expect((await u.get('/zama/sponsor')).body).toEqual({ enabled: false });
    expect((await u.post('/zama/sponsor/relay', await signed(Math.floor(Date.now() / 1000)))).status).toBe(404);
  });

  it('reports the delegate, the quota and the allowlist for a linked address', async () => {
    const res = await player.get('/zama/sponsor');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ enabled: true, linked: true, delegate: DELEGATE, delegated: false, remaining: 5 });
    expect((await unlinked.get('/zama/sponsor')).body).toEqual({ enabled: true, linked: false, delegate: DELEGATE });
  });

  it('needs a linked address to relay', async () => {
    const res = await unlinked.post('/zama/sponsor/relay', await signed(Math.floor(Date.now() / 1000)));
    expect(res.status).toBe(422);
    expect(res.body.error?.code ?? res.body.code).toBe('evm_link_required');
  });

  it('validates the body', async () => {
    const body = await signed(Math.floor(Date.now() / 1000));
    expect((await player.post('/zama/sponsor/relay', { ...body, extra: 1 })).status).toBe(400);
    expect((await player.post('/zama/sponsor/relay', { ...body, data: 'zz' })).status).toBe(400);
    expect((await player.post('/zama/sponsor/relay', { ...body, data: `0x${'00'.repeat(20_000)}` })).status).toBe(400);
  });

  it('refuses calls outside the allowlist with 422', async () => {
    const body = await signed(Math.floor(Date.now() / 1000));
    const res = await player.post('/zama/sponsor/relay', { ...body, target: '0x' + '42'.repeat(20) });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('target_not_allowed');
  });

  it('sponsors the call as a type-4 transaction to the player, then stops at the daily limit', async () => {
    const before = sent.length;
    for (let i = 0; i < 5; i++) {
      const res = await player.post('/zama/sponsor/relay', await signed(Math.floor(Date.now() / 1000)));
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({ contract: 'ConfidentialSkirmCredits', fn: 'claimFaucet()' });
    }
    expect(sent.length - before).toBe(5);
    expect(sent.at(-1)).toMatchObject({ to: wallet.address, type: 4, value: 0n });
    const res = await player.post('/zama/sponsor/relay', await signed(Math.floor(Date.now() / 1000)));
    expect(res.status).toBe(429);
    expect(JSON.stringify(res.body)).toContain('rate_limited');
    expect((await player.get('/zama/sponsor')).body.remaining).toBe(0);
  });
});
