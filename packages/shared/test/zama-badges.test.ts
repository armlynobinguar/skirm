import { describe, expect, it } from 'vitest';
import { ACHIEVEMENTS, achievementById, achievementStat, type AchievementStats } from '../src/quests';
import { MAX_BADGE_STAT, badgeIdPreimage, badgeStatValue } from '../src/zama-badges';

const stats = (o: Partial<AchievementStats> = {}): AchievementStats => ({
  matches: 12,
  wins: 7,
  practice: 3,
  ranked: 9,
  goals: 4,
  fastestGoalTicks: 51,
  quietWins: 2,
  bestStreak: 8,
  questsClaimed: 21,
  ...o,
});

describe('zama badges', () => {
  it('builds the badge id preimage for every achievement and rejects odd ids', () => {
    expect(badgeIdPreimage('first_win')).toBe('skirm-badge:first_win');
    for (const a of ACHIEVEMENTS) expect(badgeIdPreimage(a.id)).toBe(`skirm-badge:${a.id}`);
    expect(() => badgeIdPreimage('')).toThrow();
    expect(() => badgeIdPreimage('First:Win')).toThrow();
  });

  it('seals the progress value, or the fastest goal in seconds for the yes/no one', () => {
    expect(achievementStat(achievementById('wins_25')!, stats())).toBe(7);
    expect(achievementStat(achievementById('streak_7')!, stats())).toBe(8);
    expect(achievementStat(achievementById('quick_goal')!, stats())).toBe(102);
    expect(achievementStat(achievementById('quick_goal')!, stats({ fastestGoalTicks: null }))).toBe(0);
  });

  it('clamps a stat to the euint32 range', () => {
    expect(badgeStatValue(12.7)).toBe(12);
    expect(badgeStatValue(-3)).toBe(0);
    expect(badgeStatValue(Number.NaN)).toBe(0);
    expect(badgeStatValue(2 ** 40)).toBe(MAX_BADGE_STAT);
  });
});
