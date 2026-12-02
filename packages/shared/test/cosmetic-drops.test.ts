import { describe, expect, it } from 'vitest';
import {
  DROP_MILESTONE_WINS,
  DROP_POOL,
  DROP_RARITIES,
  DROP_ROLLS,
  DROP_THRESHOLDS,
  DROP_WEIGHTS,
  dropIdPreimage,
  dropOdds,
  dropRarityName,
  dropRarityOf,
  dropSource,
  dropStatus,
  isDropMilestone,
  pickDropItem,
} from '../src/cosmetic-drops';
import { shopItemById } from '../src/cosmetics';

const ID = `0x${'ab'.repeat(32)}`;

describe('cosmetic drops: odds and mapping', () => {
  it('weights cover all 256 rolls and agree with the thresholds', () => {
    expect(DROP_WEIGHTS.reduce((a, b) => a + b, 0)).toBe(DROP_ROLLS);
    let from = 0;
    DROP_WEIGHTS.forEach((w, i) => {
      if (i > 0) expect(DROP_THRESHOLDS[i - 1]).toBe(from);
      from += w;
    });
  });

  it('maps every roll to the rarity whose band holds it', () => {
    const counts = [0, 0, 0, 0];
    for (let r = 0; r < DROP_ROLLS; r++) counts[dropRarityOf(r)]!++;
    expect(counts).toEqual([...DROP_WEIGHTS]);
    expect(dropRarityOf(0)).toBe(0);
    expect(dropRarityOf(159)).toBe(0);
    expect(dropRarityOf(160)).toBe(1);
    expect(dropRarityOf(224)).toBe(2);
    expect(dropRarityOf(248)).toBe(3);
    expect(dropRarityOf(255n)).toBe(3);
    expect(() => dropRarityOf(256)).toThrow(RangeError);
    expect(() => dropRarityOf(-1)).toThrow(RangeError);
  });

  it('shows the odds table and names', () => {
    expect(dropOdds()).toEqual([
      { rarity: 'Common', weight: 160, percent: '62.5%' },
      { rarity: 'Rare', weight: 64, percent: '25%' },
      { rarity: 'Epic', weight: 24, percent: '9.4%' },
      { rarity: 'Legendary', weight: 8, percent: '3.1%' },
    ]);
    expect(dropRarityName(3)).toBe('Legendary');
    expect(dropRarityName(4)).toBeNull();
    expect(dropStatus(3n)).toBe('claimed');
    expect(dropStatus(9)).toBe('none');
  });
});

describe('cosmetic drops: milestones and items', () => {
  it('earns a drop on every fifth ranked win', () => {
    expect(DROP_MILESTONE_WINS).toBe(5);
    expect([0, 1, 4, 5, 6, 10, 15, 16].filter(isDropMilestone)).toEqual([5, 10, 15]);
    expect(dropIdPreimage('acc_1', 10)).toBe('skirm-drop:acc_1:ranked-wins:10');
  });

  it('pools only real catalog items, each in one rarity', () => {
    expect(DROP_POOL).toHaveLength(DROP_RARITIES.length);
    const all = DROP_POOL.flat();
    expect(new Set(all).size).toBe(all.length);
    for (const id of all) expect(shopItemById(id), id).toBeDefined();
  });

  it('picks an unowned item of the rarity, fixed by the drop id', () => {
    const a = pickDropItem(2, [], ID);
    expect(DROP_POOL[2]).toContain(a);
    expect(pickDropItem(2, [], ID)).toBe(a);
    const b = pickDropItem(2, [a!], ID);
    expect(DROP_POOL[2]).toContain(b);
    expect(b).not.toBe(a);
  });

  it('moves up a rarity, then down, when the rarity is all owned', () => {
    expect(DROP_POOL[3]).toContain(pickDropItem(2, DROP_POOL[2]!, ID));
    expect(DROP_POOL[2]).toContain(pickDropItem(3, [...DROP_POOL[3]!], ID));
    expect(DROP_POOL[1]).toContain(pickDropItem(3, [...DROP_POOL[3]!, ...DROP_POOL[2]!], ID));
    expect(pickDropItem(0, DROP_POOL.flat(), ID)).toBeNull();
  });

  it('records the source with the lower-case id', () => {
    expect(dropSource('0xABcd')).toBe('drop:0xabcd');
  });
});
