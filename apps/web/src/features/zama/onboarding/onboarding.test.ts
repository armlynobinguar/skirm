import { describe, expect, it } from 'vitest';
import { MIN_GAS_WEI, checklist, formatEth, waitUntil, type ChecklistInput } from './onboarding';

const A = '0x1111111111111111111111111111111111111111';
const SEALED = `0x${'01'.repeat(32)}` as const;
const ZERO = `0x${'00'.repeat(32)}` as const;
const base: ChecklistInput = { walletAddress: null, onSepolia: false, signedIn: false, linkedAddress: undefined, ethWei: null, cskirmHandle: null };

describe('onboarding checklist', () => {
  it('waits on the wallet first', () => {
    expect(checklist(base)).toEqual({
      steps: { wallet: 'ready', link: 'waiting', eth: 'waiting', cskirm: 'waiting' },
      current: 'wallet',
      allDone: false,
    });
    // Connected but on another chain is not done.
    expect(checklist({ ...base, walletAddress: A, onSepolia: false }).steps.wallet).toBe('ready');
  });

  it('needs the same address linked (any case) and signed in', () => {
    const on = { ...base, walletAddress: A, onSepolia: true };
    expect(checklist(on).steps.link).toBe('ready');
    expect(checklist({ ...on, signedIn: true, linkedAddress: '0x2222222222222222222222222222222222222222' }).steps.link).toBe('ready');
    expect(checklist({ ...on, signedIn: true, linkedAddress: A.toUpperCase().replace('0X', '0x') }).steps.link).toBe('done');
    expect(checklist({ ...on, signedIn: false, linkedAddress: A }).steps.link).toBe('ready');
  });

  it('counts ETH as done from MIN_GAS_WEI and opens cSKIRM after it', () => {
    const on = { ...base, walletAddress: A, onSepolia: true, cskirmHandle: ZERO };
    expect(checklist({ ...on, ethWei: MIN_GAS_WEI - 1n }).steps).toMatchObject({ eth: 'ready', cskirm: 'waiting' });
    expect(checklist({ ...on, ethWei: MIN_GAS_WEI }).steps).toMatchObject({ eth: 'done', cskirm: 'ready' });
  });

  it('is done when every step reads done from the chain', () => {
    const all = checklist({ walletAddress: A, onSepolia: true, signedIn: true, linkedAddress: A.toLowerCase(), ethWei: MIN_GAS_WEI, cskirmHandle: SEALED });
    expect(all).toMatchObject({ current: null, allDone: true });
    // Signed out, linking stays open, so the checklist never reads done.
    expect(checklist({ walletAddress: A, onSepolia: true, signedIn: false, linkedAddress: undefined, ethWei: MIN_GAS_WEI, cskirmHandle: SEALED })).toMatchObject({
      current: 'link',
      allDone: false,
    });
  });

  it('formats ETH and waits', () => {
    expect(formatEth(500_000_000_000_000n)).toBe('0.0005');
    expect(formatEth(10n ** 18n)).toBe('1');
    expect(formatEth(1_234_567_890_000_000_000n)).toBe('1.234567');
    expect(formatEth(0n)).toBe('0');
    const now = Date.parse('2026-12-01T00:00:00Z');
    expect(waitUntil('2026-12-01T03:20:00Z', now)).toBe('3h 20m');
    expect(waitUntil('2026-12-01T00:00:30Z', now)).toBe('30s');
    expect(waitUntil('2026-11-30T00:00:00Z', now)).toBeNull();
  });
});
