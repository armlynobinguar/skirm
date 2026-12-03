// Season prizes on Zama: once the tick locks a season, its top N (linked EVM addresses, best first)
// is posted to SeasonPrizes; a paid season is never sent again, a failed payout is retried, and
// without an operator nothing happens.
import { afterEach, describe, expect, it } from 'vitest';
import { SEASON_LOCK_GRACE_MS } from '@skirm/db';
import type { ChainPrizeSeason, SeasonPrizesOperator } from '@skirm/server';
import { processSeasonTick } from '../src/season-processor';
import { setup, type Ctx } from './helpers';

const T0 = Date.UTC(2026, 10, 2, 12);
const HOUR = 3_600_000;
const ALICE_EVM = '0x00000000000000000000000000000000000000a1';

let ctx: Ctx | undefined;
afterEach(async () => {
  await ctx?.cleanup();
  ctx = undefined;
});

class FakePrizes implements SeasonPrizesOperator {
  readonly address = '0x00000000000000000000000000000000000000ee';
  readonly paid = new Set<number>();
  readonly payouts: { season: number; winners: (string | null)[] }[] = [];
  constructor(private failures = 0) {}
  async places() {
    return 10;
  }
  async season(season: number): Promise<ChainPrizeSeason> {
    return { paid: this.paid.has(season), contributions: 0, winners: 0 };
  }
  async payout(season: number, winners: (string | null)[]) {
    if (this.failures-- > 0) throw Object.assign(new Error('rpc down'), { code: 'rpc_unavailable' });
    if (this.paid.has(season)) throw new Error('AlreadyPaid');
    this.paid.add(season);
    this.payouts.push({ season, winners });
    return `0xtx${season}`;
  }
}

async function prizeCtx(prizes?: SeasonPrizesOperator) {
  let now = T0;
  const clock = { now: () => now, sleep: async () => undefined };
  const c = await setup({ clock, ...(prizes ? { seasonPrizes: prizes } : {}) }, { clock: () => now });
  return { c, at: (t: number) => (now = t) };
}

/** A ranked v2 result between two new players at the repos' clock (A wins). */
async function rankedResult(c: Ctx, a: string, b: string) {
  const pa = await c.repos.accounts.getOrCreate({ handle: a }, c.vault);
  const pb = await c.repos.accounts.getOrCreate({ handle: b }, c.vault);
  const [agentA] = await c.repos.agents.listByOwner(pa.account.id);
  const [agentB] = await c.repos.agents.listByOwner(pb.account.id);
  const crew = (id: string) => ({ id, name: id, role: 'Runner', vision: 3, comms: 3, tier: 'standard' });
  const m = await c.repos.v2Matches.create({
    mapId: 'copper-hollow',
    ranked: true,
    teamA: pa.account.id,
    teamB: pb.account.id,
    crews: { A: [crew(agentA!.id)], B: [crew(agentB!.id)] },
  });
  await c.repos.v2Matches.finish(m.id, {
    winner: 'A',
    reason: 'goal',
    decidedBy: 'goal',
    score: { A: 3, B: 1 },
    ticks: 60,
    logHash: 'f'.repeat(64),
  });
  return { a: pa.account, b: pb.account };
}

describe('season prizes', () => {
  it('pays a locked season its top N once: linked wallets best first, an unlinked place as null', async () => {
    const prizes = new FakePrizes();
    const { c, at } = await prizeCtx(prizes);
    ctx = c;
    expect(await processSeasonTick(c.deps)).toEqual({ current: 1, locked: [], onchain: [], prizes: [] });
    at(T0 + HOUR);
    const { a } = await rankedResult(c, 'alice', 'bob');
    expect(await c.repos.accounts.linkEvmAddress(a.id, ALICE_EVM)).toEqual({ ok: true });
    const [s1] = await c.repos.seasons.list();
    at(s1!.endsAt.getTime() + SEASON_LOCK_GRACE_MS + 1);

    expect(await processSeasonTick(c.deps)).toMatchObject({ locked: [1], prizes: [{ number: 1, status: 'paid' }] });
    expect(prizes.payouts).toEqual([{ season: 1, winners: [ALICE_EVM, null] }]);

    // The next tick sees it paid on chain and sends nothing.
    expect(await processSeasonTick(c.deps)).toMatchObject({ prizes: [{ number: 1, status: 'already_paid' }] });
    expect(prizes.payouts).toHaveLength(1);
  });

  it('retries a failed payout on the next tick', async () => {
    const prizes = new FakePrizes(1);
    const { c, at } = await prizeCtx(prizes);
    ctx = c;
    await processSeasonTick(c.deps);
    const [s1] = await c.repos.seasons.list();
    at(s1!.endsAt.getTime() + SEASON_LOCK_GRACE_MS + 1);
    expect(await processSeasonTick(c.deps)).toMatchObject({ locked: [1], prizes: [{ number: 1, status: 'failed' }] });
    expect(c.logger.lines.some((l) => l.msg === 'season prizes payout failed')).toBe(true);
    // A season nobody ranked in still closes on chain (its whole pot is carried forward).
    expect(await processSeasonTick(c.deps)).toMatchObject({ prizes: [{ number: 1, status: 'paid' }] });
    expect(prizes.payouts).toEqual([{ season: 1, winners: [] }]);
  });

  it('does nothing on chain without an operator (ZAMA off or SeasonPrizes not deployed)', async () => {
    const { c, at } = await prizeCtx();
    ctx = c;
    await processSeasonTick(c.deps);
    const [s1] = await c.repos.seasons.list();
    at(s1!.endsAt.getTime() + SEASON_LOCK_GRACE_MS + 1);
    const out = await processSeasonTick(c.deps);
    expect(out).toEqual({ current: 2, locked: [1], onchain: [{ number: 1, status: 'local' }] });
    expect(out).not.toHaveProperty('prizes');
  });
});
