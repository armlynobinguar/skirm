import { describe, expect, it } from 'vitest';
import {
  SKILL_OF_THE_WEEK,
  clampLabel,
  isoWeek,
  isoWeekEndSec,
  pollIdPreimage,
  pollShares,
  pollStatus,
  pollTally,
  previousIsoWeek,
} from '../src/sealed-polls';

const at = (iso: string) => Date.parse(iso);

describe('sealed polls', () => {
  it('names the contract statuses', () => {
    expect(pollStatus(0)).toBe('none');
    expect(pollStatus(1n)).toBe('open');
    expect(pollStatus(2)).toBe('closing');
    expect(pollStatus(3)).toBe('finalized');
    expect(pollStatus(9)).toBe('none');
  });

  it('keys the weekly poll by kind and ISO week', () => {
    expect(pollIdPreimage(SKILL_OF_THE_WEEK.kind, '2026-W49')).toBe('skirm-poll:skill-of-the-week:2026-W49');
    expect(() => pollIdPreimage('Bad Kind', '2026-W49')).toThrow();
    expect(() => pollIdPreimage('ok', 'a:b')).toThrow();
  });

  it('computes ISO weeks across year boundaries', () => {
    expect(isoWeek(at('2026-12-01T10:00:00Z'))).toBe('2026-W49'); // a Tuesday
    expect(isoWeek(at('2026-11-30T00:00:00Z'))).toBe('2026-W49'); // its Monday
    expect(isoWeek(at('2026-11-29T23:59:59Z'))).toBe('2026-W48'); // the Sunday before
    expect(isoWeek(at('2027-01-01T12:00:00Z'))).toBe('2026-W53'); // Friday: still 2026's last week
    expect(isoWeek(at('2025-12-29T12:00:00Z'))).toBe('2026-W01'); // Monday of 2026's first week
    expect(previousIsoWeek(at('2026-12-01T10:00:00Z'))).toBe('2026-W48');
    expect(previousIsoWeek(at('2026-01-01T00:00:00Z'))).toBe('2025-W52');
  });

  it('ends the week at the next Monday 00:00 UTC', () => {
    expect(isoWeekEndSec(at('2026-12-01T10:00:00Z'))).toBe(at('2026-12-07T00:00:00Z') / 1000);
    expect(isoWeekEndSec(at('2026-12-06T23:59:59Z'))).toBe(at('2026-12-07T00:00:00Z') / 1000);
    expect(isoWeekEndSec(at('2026-12-07T00:00:00Z'))).toBe(at('2026-12-14T00:00:00Z') / 1000);
  });

  it('trims labels to 32 UTF-8 bytes without splitting a character', () => {
    expect(clampLabel('  Gap   Sealer ')).toBe('Gap Sealer');
    const long = clampLabel('Hold the left flank and never retreat');
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(32);
    expect(long.endsWith('…')).toBe(true);
    const emoji = clampLabel('🔒'.repeat(20));
    expect(new TextEncoder().encode(emoji).length).toBeLessThanOrEqual(32);
    expect(emoji).toBe(`${'🔒'.repeat(7)}…`);
  });

  it('tallies the last ballot per voter and leaves out-of-range ballots blank', () => {
    const ballots: [string, number][] = [
      ['0xA', 0],
      ['0xB', 2],
      ['0xa', 1], // changed its vote
      ['0xC', 7], // blank
    ];
    expect(pollTally(ballots, 3)).toEqual([0, 1, 1]);
  });

  it('turns totals into result bars, ties share the win', () => {
    expect(pollShares([3, 1, 0])).toEqual([
      { votes: 3, percent: 75, winner: true },
      { votes: 1, percent: 25, winner: false },
      { votes: 0, percent: 0, winner: false },
    ]);
    expect(pollShares([2, 2]).map((s) => s.winner)).toEqual([true, true]);
    expect(pollShares([0, 0]).map((s) => s.winner)).toEqual([false, false]);
  });
});
