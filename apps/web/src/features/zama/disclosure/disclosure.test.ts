import { describe, expect, it } from 'vitest';
import { SEPOLIA_ACL } from '@/lib/zama/config';
import { aclAddress, checkViewer, DISCLOSURE, parseShareLink, shareLink, shareWarning, type SharedValue } from './disclosure';

const OWNER = '0x1111111111111111111111111111111111111111';
const VIEWER = '0x2222222222222222222222222222222222222222';
const LADDER = '0x00000000000000000000000000000000000000d8';
const HANDLE = `0x${'ab'.repeat(32)}` as const;

const rating: SharedValue = { kind: 'rating', owner: OWNER, handle: HANDLE, contract: LADDER };

describe('selective disclosure helpers', () => {
  it('grants through the Sepolia ACL by default', () => {
    expect(aclAddress()).toBe(SEPOLIA_ACL);
  });

  it('checks the viewer address', () => {
    expect(checkViewer(VIEWER, OWNER)).toEqual({ ok: true, address: VIEWER });
    expect(checkViewer(`  ${VIEWER} `, OWNER)).toEqual({ ok: true, address: VIEWER });
    expect(checkViewer('0x1234', OWNER)).toMatchObject({ ok: false, error: expect.stringMatching(/full 0x address/) });
    expect(checkViewer(`0x${'0'.repeat(40)}`, OWNER)).toMatchObject({ ok: false, error: expect.stringMatching(/zero address/) });
    expect(checkViewer(OWNER.toUpperCase().replace('0X', '0x'), OWNER)).toMatchObject({ ok: false, error: expect.stringMatching(/your own wallet/) });
  });

  it('warns that it is this value only, forever, and cannot be taken back', () => {
    const w = shareWarning('balance', VIEWER);
    expect(w).toContain(`This lets ${VIEWER} read this exact cSKIRM balance`);
    expect(w).toMatch(/forever/);
    expect(w).toMatch(/can't be taken back/);
    expect(w).toMatch(/pass it on/);
    expect(w).toMatch(/won't see a new one unless you share again/);
  });

  it('round-trips a share link', () => {
    const url = shareLink(rating, VIEWER, 'https://skirm.example');
    expect(url.startsWith('https://skirm.example/zama/viewer?')).toBe(true);
    const parsed = parseShareLink(new URL(url).searchParams);
    expect(parsed).toEqual({ ...rating, viewer: VIEWER });
  });

  it('carries the auction id for a bid', () => {
    const bid: SharedValue = { kind: 'bid', owner: OWNER, handle: HANDLE, contract: LADDER, auctionId: 7n };
    const parsed = parseShareLink(new URLSearchParams(shareLink(bid, null).split('?')[1]));
    expect(parsed).toEqual({ ...bid, viewer: null });
  });

  it('rejects incomplete or edited links', () => {
    const q = (o: Record<string, string>) => new URLSearchParams({ k: 'rating', o: OWNER, h: HANDLE, c: LADDER, ...o });
    expect(parseShareLink(q({}))).not.toBeNull();
    expect(parseShareLink(q({ k: 'secret' }))).toBeNull();
    expect(parseShareLink(q({ o: 'bob' }))).toBeNull();
    expect(parseShareLink(q({ h: '0x12' }))).toBeNull();
    expect(parseShareLink(q({ h: `0x${'0'.repeat(64)}` }))).toBeNull();
    expect(parseShareLink(q({ k: 'bid' }))).toBeNull(); // a bid needs its auction id
    expect(parseShareLink(new URLSearchParams())).toBeNull();
  });

  it('formats each kind', () => {
    expect(DISCLOSURE.rating.format(1234n)).toBe('1234');
    expect(DISCLOSURE.balance.format(1_250_000_000n)).toBe('1,250 cSKIRM');
    expect(DISCLOSURE.bid.format(25_500_000n)).toBe('25.5 cSKIRM');
  });
});
