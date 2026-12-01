import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userDecrypt, type Handle } from './fhe';
import {
  DECRYPT_SESSION_DAYS,
  SESSION_STORAGE_KEY,
  ensureDecryptSession,
  getDecryptSession,
  lockDecryptSession,
  lockOnWalletChange,
  openDecryptSession,
  peekDecryptSession,
  resetDecryptSessionForTests,
  sessionIsFresh,
  skirmContracts,
  subscribeDecryptSession,
} from './session';

const ALICE = '0x1111111111111111111111111111111111111111';
const BOB = '0x2222222222222222222222222222222222222222';
const SEPOLIA = 11155111;
const CREDITS = skirmContracts()[0]!;
const H1 = `0x${'01'.repeat(32)}` as Handle;

/** The relayer SDK calls the session and userDecrypt make (mocked like zama.test.ts). */
function fakeInstance() {
  let n = 0;
  return {
    generateKeypair: vi.fn(() => ({ publicKey: `pub${++n}`, privateKey: `priv${n}` })),
    createEIP712: vi.fn(() => ({
      domain: { name: 'Decryption', chainId: SEPOLIA },
      types: { UserDecryptRequestVerification: [{ name: 'publicKey', type: 'bytes' }] },
      message: { publicKey: '0xpub' },
      primaryType: 'UserDecryptRequestVerification',
    }) as never),
    userDecrypt: vi.fn(async (refs: { handle: string }[]) => Object.fromEntries(refs.map((r) => [r.handle, 7n])) as never),
  };
}

function fakeSigner(address = ALICE, chainId = SEPOLIA) {
  return {
    getAddress: vi.fn(async () => address),
    provider: { getNetwork: vi.fn(async () => ({ chainId: BigInt(chainId) })) },
    signTypedData: vi.fn(async () => '0xsig'),
  };
}

beforeEach(() => {
  window.sessionStorage.clear();
  resetDecryptSessionForTests();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('decrypt session store', () => {
  it('covers every skirm contract with one signature and reuses it', async () => {
    const inst = fakeInstance();
    const signer = fakeSigner();
    const s = await openDecryptSession(inst, signer, ALICE, SEPOLIA);
    expect(s.contracts).toEqual(skirmContracts());
    expect(s.contracts.length).toBeGreaterThanOrEqual(7);
    expect(inst.createEIP712).toHaveBeenCalledWith('pub1', skirmContracts(), s.startTimestamp, DECRYPT_SESSION_DAYS);
    expect(s.signature).toBe('sig');

    const again = await ensureDecryptSession(inst, signer, ALICE.toUpperCase().replace('0X', '0x'), SEPOLIA, [CREDITS]);
    expect(again).toBe(s);
    expect(signer.signTypedData).toHaveBeenCalledTimes(1);
  });

  it('survives a reload through sessionStorage, never localStorage', async () => {
    await openDecryptSession(fakeInstance(), fakeSigner(), ALICE, SEPOLIA);
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toContain('priv1');
    expect(Object.keys(window.localStorage)).toHaveLength(0);

    resetDecryptSessionForTests(); // a reload: memory is gone, the tab's storage is not
    expect(getDecryptSession(ALICE, SEPOLIA)?.privateKey).toBe('priv1');
  });

  it('expires after its duration', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T00:00:00Z') });
    const s = await openDecryptSession(fakeInstance(), fakeSigner(), ALICE, SEPOLIA);
    expect(sessionIsFresh(s)).toBe(true);
    vi.setSystemTime(new Date('2026-12-01T23:58:00Z'));
    expect(getDecryptSession(ALICE, SEPOLIA)).toBe(s);
    vi.setSystemTime(new Date('2026-12-01T23:59:30Z')); // inside the last minute: renew early
    expect(getDecryptSession(ALICE, SEPOLIA)).toBeNull();
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('drops the session for another account or chain, and signs again', async () => {
    const inst = fakeInstance();
    await openDecryptSession(inst, fakeSigner(), ALICE, SEPOLIA);
    expect(getDecryptSession(ALICE, 1)).toBeNull();
    expect(peekDecryptSession()).toBeNull();

    await openDecryptSession(inst, fakeSigner(), ALICE, SEPOLIA);
    const bob = fakeSigner(BOB);
    const s = await ensureDecryptSession(inst, bob, BOB, SEPOLIA, [CREDITS]);
    expect(s.account).toBe(BOB);
    expect(bob.signTypedData).toHaveBeenCalledTimes(1);
  });

  it('signs again when asked for a contract outside the session', async () => {
    const inst = fakeInstance();
    const signer = fakeSigner();
    await openDecryptSession(inst, signer, ALICE, SEPOLIA);
    const other = '0x00000000000000000000000000000000000000aa';
    const s = await ensureDecryptSession(inst, signer, ALICE, SEPOLIA, [other]);
    expect(s.contracts).toContain(other);
    expect(s.contracts).toContain(CREDITS);
    expect(signer.signTypedData).toHaveBeenCalledTimes(2);
  });

  it('Lock forgets the key everywhere and notifies subscribers', async () => {
    const seen = vi.fn();
    subscribeDecryptSession(seen);
    await openDecryptSession(fakeInstance(), fakeSigner(), ALICE, SEPOLIA);
    lockDecryptSession();
    expect(peekDecryptSession()).toBeNull();
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('locks when the wallet switches account or chain, not on a same-account event', async () => {
    const handlers: Record<string, (...a: unknown[]) => void> = {};
    const eth = { on: (e: string, l: (...a: unknown[]) => void) => (handlers[e] = l), removeListener: vi.fn() };
    const stop = lockOnWalletChange(eth);
    await openDecryptSession(fakeInstance(), fakeSigner(), ALICE, SEPOLIA);

    handlers.accountsChanged!([ALICE]);
    handlers.chainChanged!('0xaa36a7');
    expect(peekDecryptSession()).not.toBeNull();

    handlers.accountsChanged!([BOB]);
    expect(peekDecryptSession()).toBeNull();

    await openDecryptSession(fakeInstance(), fakeSigner(), ALICE, SEPOLIA);
    handlers.chainChanged!('0x1');
    expect(peekDecryptSession()).toBeNull();
    stop();
    expect(eth.removeListener).toHaveBeenCalledTimes(2);
  });
});

describe('userDecrypt through the session', () => {
  it('a second reveal, even on another contract, does not ask to sign again', async () => {
    const inst = fakeInstance();
    const signer = fakeSigner();
    const [contractA, contractB] = skirmContracts();
    await expect(userDecrypt(inst as never, signer, [{ handle: H1, contractAddress: contractA! }])).resolves.toEqual([7n]);
    await expect(userDecrypt(inst as never, signer, [{ handle: H1, contractAddress: contractB! }])).resolves.toEqual([7n]);
    expect(signer.signTypedData).toHaveBeenCalledTimes(1);
    expect(inst.userDecrypt).toHaveBeenCalledTimes(2);
    // Both requests carry the session's full contract list and keypair.
    for (const call of inst.userDecrypt.mock.calls as unknown as unknown[][]) {
      expect(call.slice(1, 5)).toEqual(['priv1', 'pub1', 'sig', skirmContracts()]);
    }
  });

  it('uses a session opened by "Reveal my data" without any prompt', async () => {
    const inst = fakeInstance();
    await openDecryptSession(inst, fakeSigner(), ALICE, SEPOLIA);
    const signer = fakeSigner();
    await userDecrypt(inst as never, signer, [{ handle: H1, contractAddress: CREDITS }]);
    expect(signer.signTypedData).not.toHaveBeenCalled();
  });
});
