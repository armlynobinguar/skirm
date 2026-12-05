import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TypedDataEncoder, Wallet, getAddress, recoverAddress, verifyAuthorization, type Signer } from 'ethers';
import { describe, expect, it, vi } from 'vitest';
import type { SponsorStatus } from '@/lib/api/zamaTypes';

vi.mock('./config', () => ({ zamaConfig: { enabled: true, chainId: 11155111 } }));

import {
  SPONSORED_CALL_TYPES,
  SPONSOR_DEADLINE_SEC,
  SPONSOR_DOMAIN,
  SPONSOR_NONCE_SLOT,
  buildSponsoredCall,
  canSignAuthorization,
  detectSponsorSupport,
  isSponsorRefusal,
  sendMaybeSponsored,
} from './sponsor';

const DELEGATE = getAddress('0x' + 'de'.repeat(20));
const TARGET = '0x15d81dFa6db62CF489EaC3f2e2d72854c86b3376';
const DATA = '0x4451d89f';
const NOW = 1_800_000_000;

// A fixed test key (Wallet.createRandom trips over jsdom's Uint8Array realm).
const local = new Wallet('0x' + '0b'.repeat(32));

function status(over: Partial<Extract<SponsorStatus, { linked: true }>> = {}): SponsorStatus {
  return { enabled: true, linked: true, delegate: DELEGATE, chainId: 11155111, delegated: false, remaining: 5, limits: { perDay: 5, maxGas: '3000000' }, allow: [], ...over };
}

/** An injected-wallet stand-in: signs typed data, sends, and has no local authorize (like JsonRpcSigner). */
function injected(address = local.address) {
  const sent: unknown[] = [];
  const signer = {
    getAddress: async () => address,
    signTypedData: vi.fn((d, t, v) => local.signTypedData(d, t, v)),
    sendTransaction: vi.fn(async (tx: unknown) => (sent.push(tx), { hash: '0xself' })),
  } as unknown as Signer;
  return { signer, sent };
}

const chain = { getStorage: vi.fn(async () => '0x' + '0'.repeat(63) + '2'), getTransactionCount: vi.fn(async () => 7) };

describe('the web and the delegate contract agree', () => {
  it('on the typed data, the domain and the nonce slot', () => {
    const sol = readFileSync(join(__dirname, '../../../../../packages/fhevm/contracts/SkirmSponsoredDelegate.sol'), 'utf8');
    expect(sol).toContain('SponsoredCall(address target,bytes data,uint256 nonce,uint256 deadline)');
    expect(sol).toContain(`EIP712("${SPONSOR_DOMAIN.name}", "${SPONSOR_DOMAIN.version}")`);
    expect(sol).toContain(`STORAGE_SLOT = ${SPONSOR_NONCE_SLOT}`);
  });
});

describe('detectSponsorSupport', () => {
  const { signer } = injected();

  it('is off without a sponsor, a linked address, the same address or quota', () => {
    expect(detectSponsorSupport(null, signer, local.address, local.address)).toEqual({ mode: 'none', reason: 'off' });
    expect(detectSponsorSupport({ enabled: false }, signer, local.address, local.address)).toEqual({ mode: 'none', reason: 'off' });
    expect(detectSponsorSupport({ enabled: true, linked: false, delegate: DELEGATE }, signer, local.address, null).mode).toBe('none');
    expect(detectSponsorSupport(status(), signer, local.address, '0x' + '22'.repeat(20))).toEqual({ mode: 'none', reason: 'wrong_address' });
    expect(detectSponsorSupport(status({ remaining: 0 }), signer, local.address, local.address)).toEqual({ mode: 'none', reason: 'no_quota' });
  });

  it('needs only a signature once the account is delegated', () => {
    expect(detectSponsorSupport(status({ delegated: true }), signer, local.address, local.address.toLowerCase())).toEqual({ mode: 'delegated', delegate: DELEGATE });
  });

  it('can authorize with a local key, not with an injected wallet', () => {
    expect(canSignAuthorization(local)).toBe(true);
    expect(canSignAuthorization(signer)).toBe(false);
    expect(detectSponsorSupport(status(), local, local.address, local.address)).toEqual({ mode: 'authorize', delegate: DELEGATE });
    expect(detectSponsorSupport(status(), signer, local.address, local.address)).toEqual({ mode: 'none', reason: 'wallet_cannot_authorize' });
  });
});

describe('buildSponsoredCall', () => {
  it('signs the call for the current delegate nonce, and the authorization on first use', async () => {
    const body = await buildSponsoredCall({ signer: local, address: local.address, chain, support: { mode: 'authorize', delegate: DELEGATE }, target: TARGET, data: DATA, nowSec: NOW });
    expect(body.deadline).toBe(NOW + SPONSOR_DEADLINE_SEC);
    const digest = TypedDataEncoder.hash({ ...SPONSOR_DOMAIN, chainId: 11155111, verifyingContract: local.address }, SPONSORED_CALL_TYPES, {
      target: TARGET,
      data: DATA,
      nonce: 2n,
      deadline: body.deadline,
    });
    expect(recoverAddress(digest, body.signature)).toBe(local.address);
    const a = body.authorization!;
    expect(a).toMatchObject({ address: DELEGATE, chainId: '11155111', nonce: '7' });
    expect(verifyAuthorization({ address: a.address, chainId: BigInt(a.chainId), nonce: BigInt(a.nonce) }, { r: a.r, s: a.s, yParity: a.yParity })).toBe(local.address);
  });

  it('leaves the authorization out once delegated', async () => {
    const body = await buildSponsoredCall({ signer: local, address: local.address, chain, support: { mode: 'delegated', delegate: DELEGATE }, target: TARGET, data: DATA, nowSec: NOW });
    expect(body.authorization).toBeUndefined();
  });
});

describe('sendMaybeSponsored', () => {
  it('sends normally when the sponsor is not available', async () => {
    const { signer, sent } = injected();
    const relay = vi.fn();
    const res = await sendMaybeSponsored({ signer, address: local.address, chain, support: { mode: 'none', reason: 'wallet_cannot_authorize' }, relay, target: TARGET, data: DATA });
    expect(res).toEqual({ hash: '0xself', sponsored: false });
    expect(relay).not.toHaveBeenCalled();
    expect(sent).toEqual([{ to: TARGET, data: DATA }]);
  });

  it('goes through the sponsor when it can, and does not send it again', async () => {
    const { signer, sent } = injected();
    const relay = vi.fn(async () => ({ txHash: '0xsponsored' }));
    const res = await sendMaybeSponsored({ signer, address: local.address, chain, support: { mode: 'delegated', delegate: DELEGATE }, relay, target: TARGET, data: DATA });
    expect(res).toEqual({ hash: '0xsponsored', sponsored: true });
    expect(sent).toHaveLength(0);
  });

  it('falls back to a normal send when the sponsor refuses (e.g. the daily limit)', async () => {
    const { signer, sent } = injected();
    const relay = vi.fn(async () => {
      throw Object.assign(new Error('limited'), { status: 429, code: 'rate_limited' });
    });
    const res = await sendMaybeSponsored({ signer, address: local.address, chain, support: { mode: 'delegated', delegate: DELEGATE }, relay, target: TARGET, data: DATA });
    expect(res.sponsored).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('does not send a second time when the relay never answered', async () => {
    const { signer, sent } = injected();
    const relay = vi.fn(async () => {
      throw Object.assign(new Error('network'), { status: 0 });
    });
    await expect(sendMaybeSponsored({ signer, address: local.address, chain, support: { mode: 'delegated', delegate: DELEGATE }, relay, target: TARGET, data: DATA })).rejects.toThrow('network');
    expect(sent).toHaveLength(0);
    expect(isSponsorRefusal({ status: 422 })).toBe(true);
    expect(isSponsorRefusal({ status: 500 })).toBe(false);
  });

  it('stops when the player rejects the signature', async () => {
    const { signer, sent } = injected();
    (signer.signTypedData as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error('no'), { code: 4001 }));
    await expect(sendMaybeSponsored({ signer, address: local.address, chain, support: { mode: 'delegated', delegate: DELEGATE }, relay: vi.fn(), target: TARGET, data: DATA })).rejects.toThrow('no');
    expect(sent).toHaveLength(0);
  });
});
