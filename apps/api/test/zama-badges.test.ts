// Achievement badges on Sepolia (SkirmBadges) with the chain mocked: minted to the linked EVM
// address on unlock or on request, with the stat sealed server-side; once per player and badge.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SYSTEM_ACCOUNT_ID, type V2CrewRecord } from '@skirm/db';
import { zamaBadgeId, type ZamaBadgeMintInput, type ZamaBadgeMinter } from '@skirm/server';
import { STALE_BADGE_MINT_MS } from '../src/controllers/quests.controller';
import { setup, type Harness, type UserClient } from './helpers';

/** An in-memory SkirmBadges: records mints; `fail` makes the next sends throw. */
class FakeZamaBadges implements ZamaBadgeMinter {
  readonly address = '0x00000000000000000000000000000000000000ee';
  mints: ZamaBadgeMintInput[] = [];
  held = new Set<string>();
  fail = false;
  /** Lands the mint on chain but loses the answer. */
  loseAnswer = false;
  async hasBadge(player: string, achievementId: string) {
    return this.held.has(`${player}|${achievementId}`);
  }
  async mint(input: ZamaBadgeMintInput) {
    if (this.fail) throw new Error('rpc down');
    this.mints.push(input);
    this.held.add(`${input.player}|${input.achievementId}`);
    if (this.loseAnswer) throw new Error('timeout');
    return `0xtx${this.mints.length}`;
  }
}

const agent = (id: string): V2CrewRecord => ({ id, name: id, role: 'Builder', vision: 3, comms: 3, tier: 'standard' });

let h: Harness;
let zama: FakeZamaBadges;

async function win(accountId: string) {
  const m = await h.repos.v2Matches.create({ mapId: 'copper-hollow', ranked: false, practice: true, difficulty: 'easy', teamA: accountId, teamB: SYSTEM_ACCOUNT_ID });
  await h.repos.v2Matches.finish(m.id, { winner: 'A', reason: 'goal', ticks: 50, score: { A: 5, B: 0 }, crews: { A: [agent('a1')], B: [agent('bot')] } });
}

const ADDR = (n: number) => `0x${String(n).padStart(40, '0')}`;
async function link(accountId: string, n: number) {
  expect((await h.repos.accounts.linkEvmAddress(accountId, ADDR(n))).ok).toBe(true);
}
const badgeOf = async (u: UserClient, id: string) =>
  (await u.get('/achievements')).body.achievements.find((a: { id: string }) => a.id === id).badge;

beforeAll(async () => {
  zama = new FakeZamaBadges();
  h = await setup({ deps: { zamaBadges: zama } });
});
afterAll(async () => {
  await h.close();
});

describe('achievement badges on Sepolia', () => {
  it('needs a linked EVM address to mint', async () => {
    const u = await h.as('zb_nolink');
    await win(u.accountId);
    const res = await u.post('/achievements/first_win/badge');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('evm_link_required');
    expect(h.badges.mints).toHaveLength(0);
  });

  it('mints on request with the stat sealed for the linked address, once', async () => {
    const u = await h.as('zb_req');
    await win(u.accountId);
    await win(u.accountId);
    // Unlocked before the address was linked: nothing minted on its own.
    expect(await badgeOf(u, 'first_win')).toBeNull();
    await link(u.accountId, 1);
    expect((await u.post('/achievements/wins_25/badge')).body.error.code).toBe('not_unlocked');

    const res = await u.post('/achievements/first_win/badge');
    expect(res.status).toBe(200);
    expect(res.body.badge).toMatchObject({
      status: 'minted',
      chain: 'sepolia',
      tokenId: `sepolia:${zamaBadgeId('first_win')}`,
      owner: ADDR(1),
      txHash: expect.stringMatching(/^0xtx/),
      mintedAt: expect.any(String),
    });
    expect(zama.mints.at(-1)).toEqual({ player: ADDR(1), achievementId: 'first_win', stat: 2 });
    const n = zama.mints.length;
    const again = await u.post('/achievements/first_win/badge');
    expect(again.body.badge).toEqual(res.body.badge);
    expect(zama.mints).toHaveLength(n);
    // The fastest goal is sealed in seconds (50 ticks).
    await u.post('/achievements/quick_goal/badge');
    expect(zama.mints.at(-1)).toMatchObject({ achievementId: 'quick_goal', stat: 100 });
    expect(h.badges.mints).toHaveLength(0);
  });

  it('mints on its own when an achievement unlocks with an address linked', async () => {
    const u = await h.as('zb_auto');
    await link(u.accountId, 2);
    await win(u.accountId);
    const first = await badgeOf(u, 'first_win');
    expect(first?.status === 'pending' || first?.status === 'minted').toBe(true);
    await vi.waitFor(async () => expect((await badgeOf(u, 'first_win'))?.status).toBe('minted'));
    const mine = zama.mints.filter((m) => m.player === ADDR(2)).map((m) => m.achievementId).sort();
    expect(mine).toEqual(['first_match', 'first_win', 'quick_goal']);
  });

  it('records a failed mint and lets the player retry; a mint that landed counts', async () => {
    const u = await h.as('zb_fail');
    await win(u.accountId);
    await link(u.accountId, 3);
    zama.fail = true;
    const failed = await u.post('/achievements/first_win/badge');
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe('mint_failed');
    expect((await badgeOf(u, 'first_win')).status).toBe('failed');
    zama.fail = false;

    zama.loseAnswer = true;
    const lost = await u.post('/achievements/first_win/badge');
    zama.loseAnswer = false;
    expect(lost.status).toBe(200);
    expect(lost.body.badge).toMatchObject({ status: 'minted', txHash: null });
  });

  it('refuses a second mint while one is pending, and takes over a stale one', async () => {
    const u = await h.as('zb_stale');
    await win(u.accountId);
    await u.get('/achievements'); // unlocked before the link: nothing minted on its own
    await link(u.accountId, 4);
    expect(await h.repos.quests.startBadge(u.accountId, 'first_match', ADDR(4), 'x')).toBe(true);
    const busy = await u.post('/achievements/first_match/badge');
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('mint_in_progress');
    const saved = h.clock.now;
    try {
      h.clock.now += STALE_BADGE_MINT_MS + 1000;
      const ok = await u.post('/achievements/first_match/badge');
      expect(ok.status).toBe(200);
      expect(ok.body.badge).toMatchObject({ status: 'minted', chain: 'sepolia' });
    } finally {
      h.clock.now = saved;
    }
  });

  it('replaces a local record (it never went on chain)', async () => {
    const u = await h.as('zb_local');
    await win(u.accountId);
    await u.get('/achievements');
    expect(await h.repos.quests.startBadge(u.accountId, 'first_win', u.accountId, 'first_win:x')).toBe(true);
    await h.repos.quests.finishBadge(u.accountId, 'first_win', 'local', 'noop:1');
    expect((await badgeOf(u, 'first_win')).chain).toBe('local');
    await link(u.accountId, 5);
    const res = await u.post('/achievements/first_win/badge');
    expect(res.body.badge).toMatchObject({ status: 'minted', chain: 'sepolia', owner: ADDR(5) });
  });
});
