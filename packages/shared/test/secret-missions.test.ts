import { describe, expect, it } from 'vitest';
import {
  SECRET_MISSIONS,
  SECRET_MISSION_NOT_MET,
  secretMissionDay,
  secretMissionKindForDay,
  secretMissionMet,
  secretMissionMetric,
  secretMissionSpec,
  secretMissionTitle,
  type SecretMissionMatch,
} from '../src/secret-missions';

const win = (o: Partial<SecretMissionMatch> = {}): SecretMissionMatch => ({
  outcome: 'win',
  reason: 'goal',
  ticks: 80,
  delivered: 3,
  rivalDelivered: 1,
  talkSent: 6,
  ...o,
});

describe('secret mission specs', () => {
  it('numbers kinds in order and bounds N with a power-of-two span', () => {
    SECRET_MISSIONS.forEach((m, i) => {
      expect(m.id).toBe(i);
      expect(m.span & (m.span - 1)).toBe(0);
      expect(m.min + m.span - 1).toBeLessThan(SECRET_MISSION_NOT_MET);
    });
    expect(secretMissionSpec(1).kind).toBe('quiet_win');
    expect(() => secretMissionSpec(9)).toThrow(RangeError);
  });

  it('keeps the round target inside a ranked (Normal) match', () => {
    const g = secretMissionSpec('goal_rounds');
    // Ranked plays Normal: 150 rounds (packages/engine v2 DIFF_MODS.normal.ticks).
    expect(g.min + g.span - 1).toBeLessThan(150);
  });

  it('writes the title with a lock before the reveal and the number after', () => {
    expect(secretMissionTitle('goal_rounds', null)).toBe('Deliver the goal in at most N = 🔒 rounds');
    expect(secretMissionTitle(2, 1)).toBe('Win by exactly 1 delivered');
  });
});

describe('secretMissionMetric / secretMissionMet', () => {
  it('counts only wins', () => {
    for (const kind of SECRET_MISSIONS.map((m) => m.kind)) {
      expect(secretMissionMetric(kind, win({ outcome: 'loss' }))).toBe(SECRET_MISSION_NOT_MET);
      expect(secretMissionMetric(kind, win({ outcome: 'draw' }))).toBe(SECRET_MISSION_NOT_MET);
    }
  });

  it('goal_rounds: a goal win in at most N rounds', () => {
    expect(secretMissionMetric('goal_rounds', win())).toBe(80);
    expect(secretMissionMetric('goal_rounds', win({ reason: 'time' }))).toBe(SECRET_MISSION_NOT_MET);
    expect(secretMissionMet('goal_rounds', 80, 80)).toBe(true);
    expect(secretMissionMet('goal_rounds', 81, 80)).toBe(false);
  });

  it('quiet_win: at most N lines', () => {
    expect(secretMissionMetric('quiet_win', win({ talkSent: 4 }))).toBe(4);
    expect(secretMissionMet('quiet_win', 4, 5)).toBe(true);
    expect(secretMissionMet('quiet_win', 6, 5)).toBe(false);
  });

  it('win_margin: exactly N', () => {
    expect(secretMissionMetric('win_margin', win())).toBe(2);
    expect(secretMissionMet('win_margin', 2, 2)).toBe(true);
    expect(secretMissionMet('win_margin', 1, 2)).toBe(false);
    expect(secretMissionMet('win_margin', SECRET_MISSION_NOT_MET, SECRET_MISSION_NOT_MET)).toBe(false);
  });
});

describe('days', () => {
  it('is the UTC day number the contract uses (seconds / 86400)', () => {
    expect(secretMissionDay(Date.UTC(2026, 11, 1, 23, 59, 59))).toBe(Math.floor(Date.UTC(2026, 11, 1) / 86_400_000));
    expect(secretMissionDay(Date.UTC(2026, 11, 2))).toBe(secretMissionDay(Date.UTC(2026, 11, 1)) + 1);
  });

  it('rotates through every type', () => {
    const kinds = new Set([0, 1, 2].map((d) => secretMissionKindForDay(20_000 + d)));
    expect(kinds.size).toBe(SECRET_MISSIONS.length);
  });
});
