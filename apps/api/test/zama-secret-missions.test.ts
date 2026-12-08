// /zama/secret-mission with SecretMissions mocked: the public mission (N hidden until the reveal) and
// the reward claim, which recomputes the player's ranked matches of that day once N is public.
import type { ChainMission, SecretMissionReader } from '@skirm/server';
import { SECRET_MISSION_REWARD_CREDITS, secretMissionDay } from '@skirm/shared';
import { Wallet } from 'ethers';
import { evmLinkMessage } from '@skirm/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness, type UserClient } from './helpers';

const NOW = '2026-11-04T08:00:00Z';
const TODAY = secretMissionDay(Date.parse(NOW));
const YESTERDAY = TODAY - 1;

class FakeMissions implements SecretMissionReader {
  readonly address = '0x00000000000000000000000000000000000005ec';
  days = new Map<number, ChainMission>();
  async mission(day: number): Promise<ChainMission> {
    return this.days.get(day) ?? { day, set: false, kind: 0, revealRequested: false, revealed: false, target: null, completions: null, submissions: 0 };
  }
}

let h: Harness;
let chain: FakeMissions;
let ana: UserClient;
let ben: UserClient;

async function link(user: UserClient) {
  const w = Wallet.createRandom();
  const signature = await w.signMessage(evmLinkMessage(user.accountId, w.address));
  expect((await user.put('/zama/evm-link', { address: w.address, signature })).status).toBe(200);
}

/** A ranked match ana wins at `endedAt` by `margin` after 80 rounds. */
async function rankedWin(endedAt: string, margin: number) {
  const m = await h.repos.v2Matches.create({ mapId: 'copper-hollow', ranked: true, teamA: ana.accountId, teamB: ben.accountId });
  const saved = h.clock.now;
  h.clock.now = Date.parse(endedAt);
  await h.repos.v2Matches.finish(m.id, { winner: 'A', reason: 'goal', ticks: 80, score: { A: 1 + margin, B: 1 } });
  h.clock.now = saved;
}

beforeAll(async () => {
  chain = new FakeMissions();
  h = await setup({ now: NOW, deps: { secretMissions: chain } });
  ana = await h.as('missionana');
  ben = await h.as('missionben');
});
afterAll(() => h.close());

describe('GET /zama/secret-mission', () => {
  it('shows the type with N locked today, and yesterday revealed', async () => {
    chain.days.set(TODAY, { day: TODAY, set: true, kind: 0, revealRequested: false, revealed: false, target: null, completions: null, submissions: 3 });
    chain.days.set(YESTERDAY, { day: YESTERDAY, set: true, kind: 2, revealRequested: true, revealed: true, target: 2, completions: 12, submissions: 40 });
    const res = await h.http().get('/zama/secret-mission');
    expect(res.status).toBe(200);
    expect(res.body.contract).toBe(chain.address);
    expect(res.body.today).toMatchObject({ day: TODAY, set: true, kind: 'goal_rounds', title: 'Deliver the goal in at most N = 🔒 rounds', revealed: false, target: null, completions: null });
    expect(res.body.today.endsAt).toBe('2026-11-05T00:00:00.000Z');
    expect(res.body.yesterday).toMatchObject({ kind: 'win_margin', title: 'Win by exactly 2 delivered', revealed: true, target: 2, completions: 12 });
  });
});

describe('POST /zama/secret-mission/claim', () => {
  it('needs a linked address, a revealed mission and a ranked match that met it', async () => {
    expect((await ana.post('/zama/secret-mission/claim', { day: YESTERDAY })).body.error.code).toBe('evm_link_required');
    await link(ana);
    expect((await ana.post('/zama/secret-mission/claim', { day: TODAY })).body.error.code).toBe('not_revealed');
    expect((await ana.post('/zama/secret-mission/claim', { day: TODAY - 5 })).body.error.code).toBe('no_mission');
    // Yesterday: win by exactly 2. A win by 1 does not count, nor does today's win by 2.
    await rankedWin('2026-11-03T15:00:00Z', 1);
    await rankedWin('2026-11-04T07:00:00Z', 2);
    expect((await ana.post('/zama/secret-mission/claim', { day: YESTERDAY })).body.error.code).toBe('not_completed');
  });

  it('pays the quest reward once for a completed day (refilling credits spent today)', async () => {
    await rankedWin('2026-11-03T18:00:00Z', 2);
    const runId = 'mat_missionrun-A';
    expect((await h.repos.ledger.hold({ accountId: ana.accountId, runId, stepLimit: 30, agents: 1 })).ok).toBe(true);
    const turns = Array.from({ length: 12 }, () => ({ agent: 0, reason: null }));
    expect((await h.repos.ledger.chargeTurns(runId, turns)).ok).toBe(true);
    const res = await ana.post('/zama/secret-mission/claim', { day: YESTERDAY });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ day: YESTERDAY, rewardCredits: SECRET_MISSION_REWARD_CREDITS });
    expect((await ana.post('/zama/secret-mission/claim', { day: YESTERDAY })).body.error.code).toBe('already_claimed');
  });
});

describe('without SecretMissions', () => {
  it('answers 404 missions_disabled', async () => {
    const off = await setup({ now: NOW });
    const res = await off.http().get('/zama/secret-mission');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('missions_disabled');
    await off.close();
  });
});
