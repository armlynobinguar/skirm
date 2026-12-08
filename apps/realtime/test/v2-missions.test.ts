// Secret missions (Zama, SecretMissions on Sepolia) with the chain mocked: after a stored ranked
// match each linked player's metric is submitted for today's mission (encrypted by the operator in
// production); nothing is sent without a mission, for a match from another day, or for casual play.
import type { ChainMission, SecretMissionOperator } from '@skirm/server';
import { SECRET_MISSION_NOT_MET, secretMissionDay } from '@skirm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { RealtimeHub } from '../src/hub';
import { SecretMissionSync, missionMatchOf, type MissionRow, type MissionSyncOptions } from '../src/v2/missions';
import { FakeSocket, makeDeps, type TestDeps } from './helpers';

const FAST_V2 = { acceptMs: 500, lockMs: 400, tickMs: 1, actionMs: 200, planMs: 200 };
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const EVM_A = '0x000000000000000000000000000000000000a11c';
const EVM_B = '0x000000000000000000000000000000000000b0b0';
const NOW = Date.UTC(2026, 11, 1, 12);
const TODAY = secretMissionDay(NOW);

/** An in-memory SecretMissions: today's mission of `kind` (none when null); records submissions. */
function fakeMissions(kind: number | null = 1) {
  const calls: string[] = [];
  const done = new Set<string>();
  const op: SecretMissionOperator & { calls: string[] } = {
    calls,
    address: '0x00000000000000000000000000000000000000ee',
    async mission(day): Promise<ChainMission> {
      return { day, set: kind !== null, kind: kind ?? 0, revealRequested: false, revealed: false, target: null, completions: null, submissions: 0 };
    },
    async setMission(k) {
      calls.push(`setMission ${k}`);
      return '0xs';
    },
    async submitted(day, id, player) {
      return done.has(`${day}|${id}|${player}`);
    },
    async submit(day, id, player, metric) {
      calls.push(`submit ${day} ${id} ${player} ${metric}`);
      done.add(`${day}|${id}|${player}`);
      return '0xt';
    },
    async reveal() {
      return { target: 0, completions: 0 };
    },
  };
  return op;
}

function opts(over: Partial<MissionSyncOptions> = {}): MissionSyncOptions {
  return {
    now: () => NOW,
    retryMs: [1, 1],
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    ...over,
  };
}

const row = (o: Partial<MissionRow> = {}): MissionRow => ({
  winner: 'A',
  reason: 'goal',
  ticks: 90,
  scoreA: 3,
  scoreB: 1,
  debriefs: { A: { talk: { sent: 4, overheard: 0 } }, B: { talk: { sent: 9, overheard: 2 } } } as MissionRow['debriefs'],
  endedAt: new Date(NOW),
  ...o,
});

describe('missionMatchOf', () => {
  it('reads each side of the stored row', () => {
    expect(missionMatchOf(row(), 'A')).toEqual({ outcome: 'win', reason: 'goal', ticks: 90, delivered: 3, rivalDelivered: 1, talkSent: 4 });
    expect(missionMatchOf(row(), 'B')).toEqual({ outcome: 'loss', reason: 'goal', ticks: 90, delivered: 1, rivalDelivered: 3, talkSent: 9 });
    expect(missionMatchOf(row({ winner: 'draw' }), 'A').outcome).toBe('draw');
  });
});

describe('SecretMissionSync.afterMatch', () => {
  it("submits both players' metrics (the loser as NOT_MET), once", async () => {
    const op = fakeMissions(1);
    const sync = new SecretMissionSync(op, silent, opts());
    await sync.afterMatch('m1', row(), { A: EVM_A, B: EVM_B });
    expect(op.calls).toEqual([`submit ${TODAY} m1 ${EVM_A} 4`, `submit ${TODAY} m1 ${EVM_B} ${SECRET_MISSION_NOT_MET}`]);
    await sync.afterMatch('m1', row(), { A: EVM_A, B: EVM_B });
    expect(op.calls).toHaveLength(2);
  });

  it('submits only linked players, and nothing without a mission or across midnight', async () => {
    const op = fakeMissions(0);
    await new SecretMissionSync(op, silent, opts()).afterMatch('m2', row(), { A: undefined, B: EVM_B });
    expect(op.calls).toEqual([`submit ${TODAY} m2 ${EVM_B} ${SECRET_MISSION_NOT_MET}`]);

    const none = fakeMissions(null);
    await new SecretMissionSync(none, silent, opts()).afterMatch('m3', row(), { A: EVM_A, B: EVM_B });
    expect(none.calls).toEqual([]);

    const late = fakeMissions(1);
    await new SecretMissionSync(late, silent, opts({ now: () => NOW + 86_400_000 })).afterMatch('m4', row(), { A: EVM_A, B: EVM_B });
    expect(late.calls).toEqual([]);

    const same = fakeMissions(1);
    await new SecretMissionSync(same, silent, opts()).afterMatch('m5', row(), { A: EVM_A, B: EVM_A });
    expect(same.calls).toEqual([]);
  });

  it('retries a failed submission and logs instead of throwing', async () => {
    const op = fakeMissions(2);
    const submit = op.submit.bind(op);
    let tries = 0;
    op.submit = async (...args) => {
      if (++tries === 1) throw new Error('relayer down');
      return submit(...args);
    };
    const warned: string[] = [];
    await new SecretMissionSync(op, { ...silent, warn: (m: string) => void warned.push(m) }, opts()).afterMatch('m6', row(), { A: EVM_A });
    expect(op.calls).toEqual([`submit ${TODAY} m6 ${EVM_A} 2`]);
    expect(warned[0]).toContain('secret mission not submitted, retrying: relayer down');

    const broken = fakeMissions(1);
    broken.mission = async () => {
      throw new Error('rpc down');
    };
    const logged: string[] = [];
    await new SecretMissionSync(broken, { ...silent, warn: (m: string) => void logged.push(m) }, opts()).afterMatch('m7', row(), { A: EVM_A });
    expect(logged).toHaveLength(3);
  });
});

async function player(hub: RealtimeHub, deps: TestDeps, handle: string, evm: string) {
  const sock = new FakeSocket();
  const c = hub.connect(sock);
  await hub.message(c, JSON.stringify({ type: 'auth', devUser: handle }));
  const acc = (await deps.repos.accounts.byHandle(handle))!;
  await deps.repos.ledger.topUp({ accountId: acc.id, credits: 2000 });
  await deps.repos.accounts.linkEvmAddress(acc.id, evm);
  const agents = await deps.repos.agents.listByOwner(acc.id);
  const send = (m: unknown) => hub.message(c, JSON.stringify(m));
  return { acc, agents, send, inbox: sock.inbox };
}

describe('secret missions over the hub', () => {
  let hub: RealtimeHub | undefined;
  afterEach(async () => {
    await hub?.close();
    hub = undefined;
  });

  async function play(ranked: boolean) {
    const op = fakeMissions(1);
    const deps = await makeDeps({ v2Timing: FAST_V2, secretMissions: op });
    hub = new RealtimeHub(deps);
    const ana = await player(hub, deps, 'ana', EVM_A);
    const ben = await player(hub, deps, 'ben', EVM_B);
    const extra = ranked ? {} : { mapId: 'copper-hollow' };
    await ana.send({ type: 'v2_queue', crew: [{ agentId: ana.agents[0]!.id, tier: 'standard' }], ranked, ...extra });
    await ben.send({ type: 'v2_queue', crew: [{ agentId: ben.agents[0]!.id, tier: 'standard' }], ranked, ...extra });
    const found = await ana.inbox.next('v2_found');
    await ana.send({ type: 'v2_accept', matchId: found.matchId });
    await ben.send({ type: 'v2_accept', matchId: found.matchId });
    await ana.inbox.next('v2_lockin');
    await ana.send({ type: 'v2_lock_in', matchId: found.matchId, tiers: ['standard'] });
    await ben.send({ type: 'v2_lock_in', matchId: found.matchId, tiers: ['standard'] });
    await ana.inbox.next('v2_end', () => true, 30_000);
    await hub.close();
    hub = undefined;
    return { op, matchId: found.matchId as string };
  }

  it('submits a ranked match for both linked players (no private ladder needed)', async () => {
    const { op, matchId } = await play(true);
    const day = secretMissionDay(Date.now());
    expect(op.calls.filter((c) => c.startsWith(`submit ${day} ${matchId}`))).toHaveLength(2);
    expect(op.calls.some((c) => c.includes(EVM_A))).toBe(true);
    expect(op.calls.some((c) => c.includes(EVM_B))).toBe(true);
  });

  it('submits nothing for a casual match', async () => {
    const { op } = await play(false);
    expect(op.calls).toEqual([]);
  });
});
