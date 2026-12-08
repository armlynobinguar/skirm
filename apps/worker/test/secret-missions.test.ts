// The secret mission poller with the chain mocked: opens today's mission once (the day's rotation),
// reveals yesterday's once the day is over, and logs failures instead of throwing.
import type { ChainMission, SecretMissionOperator } from '@skirm/server';
import { secretMissionDay, secretMissionKindForDay, secretMissionSpec } from '@skirm/shared';
import { describe, expect, it } from 'vitest';
import { missionPollMs, processSecretMissionTick } from '../src/secret-missions';

const NOW = Date.UTC(2026, 11, 1, 0, 3);
const DAY = secretMissionDay(NOW);

function fakeOperator(days: Record<number, Partial<ChainMission>> = {}) {
  const calls: string[] = [];
  const state = new Map<number, ChainMission>();
  for (const [d, m] of Object.entries(days))
    state.set(Number(d), { day: Number(d), set: true, kind: 0, revealRequested: false, revealed: false, target: null, completions: null, submissions: 0, ...m });
  const op: SecretMissionOperator = {
    address: '0x00000000000000000000000000000000000000ee',
    async mission(day) {
      return state.get(day) ?? { day, set: false, kind: 0, revealRequested: false, revealed: false, target: null, completions: null, submissions: 0 };
    },
    async setMission(kind) {
      calls.push(`setMission ${kind}`);
      state.set(DAY, { day: DAY, set: true, kind, revealRequested: false, revealed: false, target: null, completions: null, submissions: 0 });
      return '0xs';
    },
    async submitted() {
      return false;
    },
    async submit() {
      return '0xt';
    },
    async reveal(day) {
      calls.push(`reveal ${day}`);
      Object.assign(state.get(day)!, { revealRequested: true, revealed: true, target: 7, completions: 3 });
      return { target: 7, completions: 3 };
    },
  };
  return { op, calls };
}

const logs: string[] = [];
const deps = {
  clock: { now: () => NOW, sleep: async () => undefined },
  logger: { info: (m: string) => void logs.push(m), warn: (m: string) => void logs.push(`warn ${m}`), error: (m: string) => void logs.push(`error ${m}`) },
};

describe('processSecretMissionTick', () => {
  it("opens today's mission with the day's type and reveals yesterday's, once", async () => {
    const { op, calls } = fakeOperator({ [DAY - 1]: { kind: 1 } });
    const out = await processSecretMissionTick(deps, op);
    expect(out).toEqual({ day: DAY, opened: secretMissionKindForDay(DAY), revealed: { day: DAY - 1, target: 7, completions: 3 } });
    expect(calls).toEqual([`setMission ${secretMissionSpec(secretMissionKindForDay(DAY)).id}`, `reveal ${DAY - 1}`]);
    // The next pass has nothing left to do.
    expect(await processSecretMissionTick(deps, op)).toEqual({ day: DAY, opened: null, revealed: null });
    expect(calls).toHaveLength(2);
  });

  it('skips a day without a mission and logs chain failures', async () => {
    const { op, calls } = fakeOperator();
    op.setMission = async () => {
      throw Object.assign(new Error('nonce too low'), { code: 'NONCE_EXPIRED' });
    };
    logs.length = 0;
    const out = await processSecretMissionTick(deps, op);
    expect(out.opened).toBeNull();
    expect(calls).toEqual([]);
    expect(logs).toEqual(['warn secret mission not opened']);
  });

  it('reads the poll interval with a floor', () => {
    expect(missionPollMs({})).toBe(300_000);
    expect(missionPollMs({ ZAMA_MISSIONS_POLL_MS: '60000' })).toBe(60_000);
    expect(missionPollMs({ ZAMA_MISSIONS_POLL_MS: '10' })).toBe(300_000);
  });
});
