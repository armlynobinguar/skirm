import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sepolia, ConfidentialSkirmCreditsAbi } from '@skirm/fhevm/generated';
import { Interface, Wallet, getAddress, id, type TransactionRequest } from 'ethers';
import { describe, expect, it } from 'vitest';
import { OperatorQueue } from '../src/zama/operator-queue';
import {
  DEFAULT_SPONSOR_LIMITS,
  DELEGATION_PREFIX,
  GasSponsor,
  SPONSORED_CALL_TYPES,
  SPONSOR_DOMAIN,
  SPONSOR_NONCE_SLOT,
  SponsorAllowlist,
  SponsorError,
  SponsorLimiter,
  MemorySponsorCounters,
  createGasSponsor,
  sponsorConfig,
  type SponsorChain,
  type SponsorConfig,
  type SponsorRequest,
  type WireAuthorization,
} from '../src/zama/sponsor';

const CHAIN_ID = sepolia.chainId;
const DELEGATE = getAddress('0x' + 'de'.repeat(20));
const C = sepolia.contracts;
const CREDITS = C.ConfidentialSkirmCredits!;
const MATCH = C.SkirmMatch!;
const token = new Interface(ConfidentialSkirmCreditsAbi);
const NOW = 1_800_000_000;
const SPONSOR_KEY = '0x' + '5a'.repeat(32);

const cfg: SponsorConfig = {
  rpcUrl: 'http://rpc.invalid',
  chainId: CHAIN_ID,
  delegate: DELEGATE,
  limits: { ...DEFAULT_SPONSOR_LIMITS },
};

/** A chain fake: one EOA's code, nonces and gas, records every send. */
function fakeChain(over: Partial<{ code: string; txNonce: number; delegateNonce: bigint; fee: bigint; gas: bigint; reverts: boolean }> = {}) {
  const state = { code: '0x', txNonce: 0, delegateNonce: 0n, fee: 1_000_000_000n, gas: 400_000n, reverts: false, ...over };
  const sent: TransactionRequest[] = [];
  const chain: SponsorChain = {
    sponsorAddress: new Wallet(SPONSOR_KEY).address,
    getCode: async () => state.code,
    getTransactionCount: async () => state.txNonce,
    getStorageAt: async (_a, slot) => {
      expect(slot).toBe(SPONSOR_NONCE_SLOT);
      return '0x' + state.delegateNonce.toString(16).padStart(64, '0');
    },
    maxFeePerGas: async () => state.fee,
    estimateGas: async () => {
      if (state.reverts) throw new Error('execution reverted');
      return state.gas;
    },
    send: async (tx) => {
      sent.push(tx);
      return { hash: `0x${String(sent.length).padStart(64, '0')}` };
    },
  };
  return { chain, sent, state };
}

function captureLog() {
  const lines: string[] = [];
  return { lines, log: { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m) } };
}

function sponsorWith(chain: SponsorChain, limiter = new SponsorLimiter(5, 500, () => NOW * 1000), log = captureLog().log) {
  return new GasSponsor(cfg, chain, new SponsorAllowlist(), limiter, new OperatorQueue(), log, () => NOW);
}

const player = Wallet.createRandom();

async function signedCall(target: string, data: string, opts: { nonce?: bigint; deadline?: number; signer?: Wallet | typeof player; chainId?: number } = {}) {
  const deadline = opts.deadline ?? NOW + 300;
  const signature = await (opts.signer ?? player).signTypedData(
    { ...SPONSOR_DOMAIN, chainId: opts.chainId ?? CHAIN_ID, verifyingContract: player.address },
    SPONSORED_CALL_TYPES,
    { target, data, nonce: opts.nonce ?? 0n, deadline },
  );
  return { target, data, deadline, signature };
}

async function wireAuth(opts: { address?: string; chainId?: number; nonce?: number; signer?: Wallet | typeof player } = {}): Promise<WireAuthorization> {
  const a = await (opts.signer ?? player).authorize({ address: opts.address ?? cfg.delegate, chainId: BigInt(opts.chainId ?? CHAIN_ID), nonce: BigInt(opts.nonce ?? 0) });
  return { address: a.address, chainId: a.chainId.toString(), nonce: a.nonce.toString(), r: a.signature.r, s: a.signature.s, yParity: a.signature.yParity };
}

const claim = token.encodeFunctionData('claimFaucet');

async function request(over: Partial<SponsorRequest> = {}, call?: Awaited<ReturnType<typeof signedCall>>): Promise<SponsorRequest> {
  const c = call ?? (await signedCall(CREDITS, claim));
  return { accountId: 'acc-1', address: player.address, ...c, authorization: await wireAuth(), ...over };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof SponsorError) return e.code;
    throw e;
  }
  return 'ok';
}

describe('the delegate contract and the server agree', () => {
  const sol = readFileSync(join(__dirname, '../../fhevm/contracts/SkirmSponsoredDelegate.sol'), 'utf8');

  it('on the typed data, the domain and the nonce slot', () => {
    expect(sol).toContain('SponsoredCall(address target,bytes data,uint256 nonce,uint256 deadline)');
    expect(sol).toContain(`EIP712("${SPONSOR_DOMAIN.name}", "${SPONSOR_DOMAIN.version}")`);
    expect(sol).toContain(`STORAGE_SLOT = ${SPONSOR_NONCE_SLOT}`);
  });
});

describe('sponsorConfig gating', () => {
  const base = { ZAMA_ENABLED: '1', ZAMA_SPONSOR_KEY: SPONSOR_KEY, ZAMA_SPONSOR_DELEGATE_ADDRESS: DELEGATE };

  it('is off unless ZAMA_ENABLED, a key and the delegate address are all set', () => {
    expect(sponsorConfig({ ...base, ZAMA_ENABLED: '' }).config).toBeNull();
    expect(sponsorConfig({ ...base, ZAMA_SPONSOR_KEY: '' }).config).toBeNull();
    expect(sponsorConfig({ ...base, ZAMA_SPONSOR_KEY: 'nope' }).config).toBeNull();
    expect(sponsorConfig({ ...base, ZAMA_SPONSOR_DELEGATE_ADDRESS: '' }).config).toBeNull();
    const on = sponsorConfig(base);
    expect(sponsorConfig({ ...base, ZAMA_SPONSOR_DELEGATE_ADDRESS: DELEGATE.toLowerCase() }).config?.delegate).toBe(DELEGATE);
    expect(on.config?.limits.perDay).toBe(5);
  });

  it('reads the limits, and falls back on nonsense values', () => {
    const on = sponsorConfig({ ...base, ZAMA_SPONSOR_DAILY_TX: '3', ZAMA_SPONSOR_MAX_GAS: '1000000', ZAMA_SPONSOR_MAX_FEE_GWEI: '2' });
    expect(on.config?.limits).toMatchObject({ perDay: 3, maxGas: 1_000_000n, maxFeePerGas: 2_000_000_000n });
    const bad = sponsorConfig({ ...base, ZAMA_SPONSOR_DAILY_TX: '-1', ZAMA_SPONSOR_MAX_GAS: 'lots', ZAMA_SPONSOR_MAX_FEE_GWEI: '0' });
    expect(bad.config?.limits).toMatchObject({ perDay: 5, maxGas: 3_000_000n, maxFeePerGas: 30_000_000_000n });
  });

  it('never logs the key when it is off or malformed', () => {
    const { lines, log } = captureLog();
    expect(createGasSponsor({ ...base, ZAMA_SPONSOR_DELEGATE_ADDRESS: '' }, log)).toBeNull();
    expect(createGasSponsor({ ...base, ZAMA_SPONSOR_KEY: SPONSOR_KEY.slice(0, 40) }, log)).toBeNull();
    expect(lines.length).toBe(2);
    expect(lines.join('\n')).not.toContain(SPONSOR_KEY.slice(2, 40));
    expect(createGasSponsor({ ZAMA_SPONSOR_KEY: SPONSOR_KEY }, log)).toBeNull();
  });
});

describe('SponsorAllowlist', () => {
  const allow = new SponsorAllowlist();

  it('allows the player-facing skirm calls', () => {
    expect(allow.check(CREDITS, claim)).toEqual({ contract: 'ConfidentialSkirmCredits', fn: 'claimFaucet()' });
    expect(allow.check(MATCH.toLowerCase(), new Interface(['function reveal(bytes32)']).encodeFunctionData('reveal', [id('m')])).contract).toBe('SkirmMatch');
  });

  it('refuses other contracts', () => {
    expect(() => allow.check('0x' + '12'.repeat(20), claim)).toThrow(expect.objectContaining({ code: 'target_not_allowed' }));
  });

  it('refuses owner functions and transfers to arbitrary addresses', () => {
    const setFaucet = token.encodeFunctionData('setFaucet', [1n, 1n]);
    const transfer = token.encodeFunctionData('confidentialTransfer(address,bytes32,bytes)', [player.address, id('h'), '0x']);
    const settle = new Interface(['function settle(bytes32,uint8,bytes32)']).encodeFunctionData('settle', [id('m'), 0, id('l')]);
    for (const [target, data] of [[CREDITS, setFaucet], [CREDITS, transfer], [MATCH, settle]] as const)
      expect(() => allow.check(target, data)).toThrow(expect.objectContaining({ code: 'function_not_allowed' }));
  });

  it('only sponsors cSKIRM operator approvals for skirm game contracts', () => {
    expect(allow.check(CREDITS, token.encodeFunctionData('setOperator', [MATCH, 1n])).fn).toBe('setOperator(address,uint48)');
    expect(() => allow.check(CREDITS, token.encodeFunctionData('setOperator', [player.address, 1n]))).toThrow(
      expect.objectContaining({ code: 'operator_not_allowed' }),
    );
  });

  it('refuses malformed or padded calldata', () => {
    for (const data of ['0x', '0x1234', 'claimFaucet', `${claim}00`, `${token.encodeFunctionData('setOperator', [MATCH, 1n]).slice(0, 40)}`])
      expect(() => allow.check(CREDITS, data)).toThrow(expect.objectContaining({ code: 'bad_calldata' }));
  });

  it('lists what it sponsors', () => {
    const names = allow.list().map((e) => e.contract);
    expect(names).toEqual(expect.arrayContaining(['ConfidentialSkirmCredits', 'SkirmMatch', 'FogSkirm', 'SkillAuction', 'MatchPredictions', 'PrivateLadder']));
  });
});

describe('SponsorLimiter', () => {
  it('allows N a day per account and per address, then refuses, and resets the next UTC day', async () => {
    let now = Date.UTC(2026, 11, 1, 12);
    const lim = new SponsorLimiter(5, 500, () => now);
    for (let i = 0; i < 5; i++) await lim.reserve('a', '0xAA');
    expect(await lim.remaining('a', '0xaa')).toBe(0);
    await expect(lim.reserve('a', '0xBB')).rejects.toMatchObject({ code: 'rate_limited' });
    // Another account on the same address is limited too.
    await expect(lim.reserve('b', '0xaa')).rejects.toMatchObject({ code: 'rate_limited' });
    // Refusals do not eat into anyone's count.
    expect(await lim.remaining('b', '0xbb')).toBe(5);
    now = Date.UTC(2026, 11, 2, 0, 0, 1);
    expect(await lim.remaining('a', '0xaa')).toBe(5);
    await expect(lim.reserve('a', '0xaa')).resolves.toBeTruthy();
  });

  it('never lets concurrent requests past the limit', async () => {
    const lim = new SponsorLimiter(5, 500, () => 0);
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => lim.reserve('a', '0x1')));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
  });

  it('stops everyone once the daily budget is used', async () => {
    const lim = new SponsorLimiter(5, 2, () => 0);
    await lim.reserve('a', '0x1');
    await lim.reserve('b', '0x2');
    await expect(lim.reserve('c', '0x3')).rejects.toMatchObject({ code: 'budget_exhausted' });
    expect(await lim.remaining('c', '0x3')).toBe(0);
  });

  it('gives a released slot back', async () => {
    const lim = new SponsorLimiter(1, 10, () => 0);
    await lim.release(await lim.reserve('a', '0x1'));
    expect(await lim.remaining('a', '0x1')).toBe(1);
  });

  it('counts through a shared store', async () => {
    const store = new MemorySponsorCounters(() => 0);
    const one = new SponsorLimiter(2, 10, () => 0, store);
    const two = new SponsorLimiter(2, 10, () => 0, store);
    await one.reserve('a', '0x1');
    await two.reserve('a', '0x1');
    await expect(one.reserve('a', '0x1')).rejects.toMatchObject({ code: 'rate_limited' });
  });
});

describe('GasSponsor.relay', () => {
  it('sends a type-4 transaction to the player with the authorization on first use', async () => {
    const { chain, sent } = fakeChain();
    const { lines, log } = captureLog();
    const res = await sponsorWith(chain, undefined, log).relay(await request());
    expect(res.call.fn).toBe('claimFaucet()');
    expect(sent).toHaveLength(1);
    const tx = sent[0]!;
    expect(tx.to).toBe(player.address);
    expect(tx.type).toBe(4);
    expect(tx.value).toBe(0n);
    expect(tx.authorizationList?.[0]?.address).toBe(cfg.delegate);
    expect(tx.gasLimit).toBe(480_000n);
    expect(tx.maxFeePerGas).toBe(cfg.limits.maxFeePerGas);
    expect(lines.join('\n')).not.toContain(SPONSOR_KEY.slice(2));
  });

  it('sends a plain type-2 transaction once the account is delegated', async () => {
    const { chain, sent } = fakeChain({ code: `${DELEGATION_PREFIX}${cfg.delegate.slice(2).toLowerCase()}`, delegateNonce: 2n });
    const call = await signedCall(CREDITS, claim, { nonce: 2n });
    await sponsorWith(chain).relay(await request({ authorization: undefined }, call));
    expect(sent[0]?.type).toBe(2);
    expect(sent[0]?.authorizationList).toBeUndefined();
  });

  it('refuses calls outside the allowlist before touching the chain', async () => {
    const { chain, sent } = fakeChain();
    const bad = await signedCall(CREDITS, token.encodeFunctionData('setFaucet', [1n, 1n]));
    expect(await code(sponsorWith(chain).relay(await request({}, bad)))).toBe('function_not_allowed');
    const elsewhere = await signedCall('0x' + '34'.repeat(20), claim);
    expect(await code(sponsorWith(chain).relay(await request({}, elsewhere)))).toBe('target_not_allowed');
    expect(sent).toHaveLength(0);
  });

  it('refuses past and far-future deadlines', async () => {
    const { chain } = fakeChain();
    expect(await code(sponsorWith(chain).relay(await request({}, await signedCall(CREDITS, claim, { deadline: NOW - 1 }))))).toBe('bad_deadline');
    expect(await code(sponsorWith(chain).relay(await request({}, await signedCall(CREDITS, claim, { deadline: NOW + 3600 }))))).toBe('bad_deadline');
  });

  it('refuses contracts and accounts delegated elsewhere', async () => {
    expect(await code(sponsorWith(fakeChain({ code: '0x6080' }).chain).relay(await request()))).toBe('account_not_supported');
    const other = fakeChain({ code: `${DELEGATION_PREFIX}${'ab'.repeat(20)}` });
    expect(await code(sponsorWith(other.chain).relay(await request()))).toBe('account_not_supported');
  });

  it('needs a valid authorization while the account is not delegated', async () => {
    const { chain } = fakeChain({ txNonce: 3 });
    const s = sponsorWith(chain);
    expect(await code(s.relay(await request({ authorization: undefined })))).toBe('authorization_required');
    expect(await code(s.relay(await request({ authorization: await wireAuth({ nonce: 3, address: '0x' + '77'.repeat(20) }) })))).toBe('bad_authorization');
    expect(await code(s.relay(await request({ authorization: await wireAuth({ nonce: 3, chainId: 0 }) })))).toBe('bad_authorization');
    expect(await code(s.relay(await request({ authorization: await wireAuth({ nonce: 3, chainId: 1 }) })))).toBe('bad_authorization');
    expect(await code(s.relay(await request({ authorization: await wireAuth({ nonce: 2 }) })))).toBe('bad_authorization');
    const stranger = Wallet.createRandom();
    expect(await code(s.relay(await request({ authorization: await wireAuth({ nonce: 3, signer: stranger }) })))).toBe('bad_authorization');
    expect(await code(s.relay(await request({ authorization: { ...(await wireAuth({ nonce: 3 })), r: '0x12' } })))).toBe('bad_authorization');
    expect(await code(s.relay(await request({ authorization: await wireAuth({ nonce: 3 }) })))).toBe('ok');
  });

  it('needs the call signed by the account for its current nonce and this chain', async () => {
    const { chain, sent } = fakeChain({ delegateNonce: 1n });
    const s = sponsorWith(chain);
    expect(await code(s.relay(await request({}, await signedCall(CREDITS, claim, { nonce: 0n }))))).toBe('bad_signature');
    expect(await code(s.relay(await request({}, await signedCall(CREDITS, claim, { nonce: 1n, signer: Wallet.createRandom() }))))).toBe('bad_signature');
    expect(await code(s.relay(await request({}, await signedCall(CREDITS, claim, { nonce: 1n, chainId: 1 }))))).toBe('bad_signature');
    expect(await code(s.relay(await request({ signature: '0xdead' }, await signedCall(CREDITS, claim, { nonce: 1n }))))).toBe('bad_signature');
    // A signature for one call does not cover another.
    const signed = await signedCall(CREDITS, claim, { nonce: 1n });
    const other = token.encodeFunctionData('setOperator', [MATCH, 1n]);
    expect(await code(s.relay(await request({}, { ...signed, data: other })))).toBe('bad_signature');
    expect(sent).toHaveLength(0);
  });

  it('sponsors five a day per account, and failed requests do not use a slot', async () => {
    const { chain, state } = fakeChain({ code: `${DELEGATION_PREFIX}${cfg.delegate.slice(2).toLowerCase()}` });
    const s = sponsorWith(chain);
    state.reverts = true;
    expect(await code(s.relay(await request({ authorization: undefined })))).toBe('call_reverts');
    state.reverts = false;
    for (let i = 0; i < 5; i++) {
      state.delegateNonce = BigInt(i);
      expect(await code(s.relay(await request({ authorization: undefined }, await signedCall(CREDITS, claim, { nonce: BigInt(i) }))))).toBe('ok');
    }
    state.delegateNonce = 5n;
    expect(await code(s.relay(await request({ authorization: undefined }, await signedCall(CREDITS, claim, { nonce: 5n }))))).toBe('rate_limited');
    expect((await s.status('acc-1', player.address)).remaining).toBe(0);
  });

  it('caps the gas price and the gas', async () => {
    const pricey = fakeChain({ fee: cfg.limits.maxFeePerGas + 1n });
    expect(await code(sponsorWith(pricey.chain).relay(await request()))).toBe('gas_price_too_high');
    const heavy = fakeChain({ gas: cfg.limits.maxGas + 1n });
    expect(await code(sponsorWith(heavy.chain).relay(await request()))).toBe('gas_cap');
    // Near the cap, the margin is clipped to the cap.
    const close = fakeChain({ gas: cfg.limits.maxGas - 1n });
    await sponsorWith(close.chain).relay(await request());
    expect(close.sent[0]?.gasLimit).toBe(cfg.limits.maxGas);
  });

  it('reports its status', async () => {
    const { chain } = fakeChain();
    const st = await sponsorWith(chain).status('acc-1', player.address);
    expect(st).toMatchObject({ enabled: true, delegate: cfg.delegate, chainId: CHAIN_ID, delegated: false, remaining: 5 });
    expect(st.allow.length).toBeGreaterThan(0);
  });
});
