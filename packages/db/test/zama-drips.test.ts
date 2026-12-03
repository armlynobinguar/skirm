// "Get started on Sepolia" drip limits (zama_drips): one per account and per address a day, a
// global daily cap, and a failed send gives its slot back.
import { describe, expect, it } from 'vitest';
import { DRIP_WINDOW_MS } from '../src/index';
import { setup, signUp } from './helpers';

const A1 = '0x1111111111111111111111111111111111111111';
const A2 = '0x2222222222222222222222222222222222222222';
const A3 = '0x3333333333333333333333333333333333333333';
const T0 = new Date('2026-12-01T10:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

describe('zama drips', () => {
  it('allows one drip per account a day, whatever the address', async () => {
    const ctx = await setup();
    const ana = await signUp(ctx, 'ana');
    const row = await ctx.repos.drips.reserve({ accountId: ana.id, address: A1.toUpperCase().replace('0X', '0x'), amountWei: 500n, dailyCap: 50, now: T0 });
    expect(row).toMatchObject({ status: 'pending', address: A1, amountWei: '500' });
    expect(row.id).toMatch(/^drp_/);
    await ctx.repos.drips.markSent(row.id, '0xabc');
    await expect(
      ctx.repos.drips.reserve({ accountId: ana.id, address: A2, amountWei: 500n, dailyCap: 50, now: at(60_000) }),
    ).rejects.toMatchObject({ code: 'drip_cooldown', details: { retryAt: at(DRIP_WINDOW_MS).toISOString() } });
    expect(await ctx.repos.drips.nextAt(ana.id, null, at(60_000))).toEqual(at(DRIP_WINDOW_MS));
    // A day later it is free again.
    await ctx.repos.drips.reserve({ accountId: ana.id, address: A2, amountWei: 500n, dailyCap: 50, now: at(DRIP_WINDOW_MS + 1) });
  });

  it('allows one drip per address a day, across accounts', async () => {
    const ctx = await setup();
    const ana = await signUp(ctx, 'ana');
    const ben = await signUp(ctx, 'ben');
    await ctx.repos.drips.reserve({ accountId: ana.id, address: A1, amountWei: 500n, dailyCap: 50, now: T0 });
    await expect(
      ctx.repos.drips.reserve({ accountId: ben.id, address: A1, amountWei: 500n, dailyCap: 50, now: at(1000) }),
    ).rejects.toMatchObject({ code: 'drip_cooldown' });
    expect(await ctx.repos.drips.nextAt(ben.id, A1, at(1000))).toEqual(at(DRIP_WINDOW_MS));
    expect(await ctx.repos.drips.nextAt(ben.id, A2, at(1000))).toBeNull();
  });

  it('gives a failed drip its slot back', async () => {
    const ctx = await setup();
    const ana = await signUp(ctx, 'ana');
    const row = await ctx.repos.drips.reserve({ accountId: ana.id, address: A1, amountWei: 500n, dailyCap: 50, now: T0 });
    await ctx.repos.drips.markFailed(row.id);
    const again = await ctx.repos.drips.reserve({ accountId: ana.id, address: A1, amountWei: 500n, dailyCap: 50, now: at(1000) });
    expect(again.id).not.toBe(row.id);
  });

  it('stops at the global daily cap', async () => {
    const ctx = await setup();
    const [ana, ben, cy] = [await signUp(ctx, 'ana'), await signUp(ctx, 'ben'), await signUp(ctx, 'cy')];
    await ctx.repos.drips.reserve({ accountId: ana.id, address: A1, amountWei: 500n, dailyCap: 2, now: T0 });
    await ctx.repos.drips.reserve({ accountId: ben.id, address: A2, amountWei: 500n, dailyCap: 2, now: at(1000) });
    await expect(
      ctx.repos.drips.reserve({ accountId: cy.id, address: A3, amountWei: 500n, dailyCap: 2, now: at(2000) }),
    ).rejects.toMatchObject({ code: 'drip_daily_cap', details: { cap: 2 } });
    expect(await ctx.repos.drips.sentToday(at(2000))).toBe(2);
    expect(await ctx.repos.drips.sentToday(at(DRIP_WINDOW_MS + 1001))).toBe(0);
  });

  it('serialises reservations made at once', async () => {
    const ctx = await setup();
    const ana = await signUp(ctx, 'ana');
    const res = await Promise.allSettled([
      ctx.repos.drips.reserve({ accountId: ana.id, address: A1, amountWei: 500n, dailyCap: 50, now: T0 }),
      ctx.repos.drips.reserve({ accountId: ana.id, address: A1, amountWei: 500n, dailyCap: 50, now: T0 }),
    ]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});
