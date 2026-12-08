import { describe, expect, it } from 'vitest';
import {
  checkSealedBracket,
  cskirmUnits,
  sealedBracket,
  sealedBracketOrder,
  sealedPrizeSplit,
  sealedTournamentStatus,
  splitmix64,
} from '../src/sealed-tournament';

describe('splitmix64', () => {
  it('matches the reference splitmix64 outputs for seed 0', () => {
    const next = splitmix64(0n);
    // Reference values of splitmix64 (Vigna) starting from state 0.
    expect(next()).toBe(0xe220a8397b1dcdafn);
    expect(next()).toBe(0x6e789e6aa1b965f4n);
    expect(next()).toBe(0x06c45d188009454fn);
  });

  it('wraps around at 2^64 and refuses values outside uint64', () => {
    const next = splitmix64((1n << 64n) - 1n);
    expect(next()).toBeLessThan(1n << 64n);
    expect(() => splitmix64(-1n)).toThrow(RangeError);
    expect(() => splitmix64(1n << 64n)).toThrow(RangeError);
  });
});

describe('sealedBracketOrder', () => {
  it('is a permutation of 0..n-1 and the same for the same seed', () => {
    for (const n of [4, 8, 16]) {
      const a = sealedBracketOrder(123456789n, n);
      expect([...a].sort((x, y) => x - y)).toEqual(Array.from({ length: n }, (_, i) => i));
      expect(sealedBracketOrder('123456789', n)).toEqual(a);
    }
  });

  it('differs across seeds', () => {
    const seen = new Set<string>();
    for (let s = 0n; s < 50n; s++) seen.add(sealedBracketOrder(s * 7919n + 1n, 8).join(','));
    expect(seen.size).toBeGreaterThan(40);
  });

  it('is close to uniform over many seeds (every entrant lands in position 0 about 1/n of the time)', () => {
    const n = 4;
    const counts = new Array(n).fill(0);
    const next = splitmix64(42n);
    for (let i = 0; i < 4000; i++) counts[sealedBracketOrder(next(), n)[0]!]++;
    for (const c of counts) expect(Math.abs(c - 1000)).toBeLessThan(150);
  });

  it('handles 0 and 1 entrants', () => {
    expect(sealedBracketOrder(5n, 0)).toEqual([]);
    expect(sealedBracketOrder(5n, 1)).toEqual([0]);
  });
});

describe('checkSealedBracket', () => {
  const entrants = ['0xAA', '0xbb', '0xcc', '0xdd'];

  it('accepts the bracket the seed gives (any case) and flags a swapped one', () => {
    const bracket = sealedBracket(99n, entrants);
    expect(checkSealedBracket(99n, entrants, bracket.map((a) => a.toUpperCase())).ok).toBe(true);
    const swapped = [bracket[1]!, bracket[0]!, ...bracket.slice(2)];
    const r = checkSealedBracket(99n, entrants, swapped);
    expect(r.ok).toBe(false);
    expect(r.mismatches).toEqual([0, 1]);
  });
});

describe('sealedPrizeSplit', () => {
  it('pays 70/30 and keeps every unit', () => {
    expect(sealedPrizeSplit(1000n)).toEqual({ champion: 700n, runnerUp: 300n });
    const s = sealedPrizeSplit(333n);
    expect(s.champion + s.runnerUp).toBe(333n);
  });

  it('gives the champion everything when the runner-up never paid', () => {
    expect(sealedPrizeSplit(1000n, false)).toEqual({ champion: 1000n, runnerUp: 0n });
  });
});

describe('helpers', () => {
  it('maps status numbers and converts whole cSKIRM', () => {
    expect(sealedTournamentStatus(2)).toBe('seeding');
    expect(sealedTournamentStatus(99n)).toBe('none');
    expect(cskirmUnits(25)).toBe(25_000_000n);
  });
});
