import { describe, expect, it, vi } from 'vitest';
import { matchesLabel, rankState, revealMyRating, tierLabel } from './ladder';

const H = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as `0x${string}`;

describe('private ladder helpers', () => {
  it('derives the card state from the public record', () => {
    expect(rankState({ registered: false, tierPending: false, tierHandle: H(0) })).toBe('unregistered');
    expect(rankState({ registered: true, tierPending: false, tierHandle: H(0) })).toBe('unrated');
    expect(rankState({ registered: true, tierPending: true, tierHandle: H(7) })).toBe('pending');
    expect(rankState({ registered: true, tierPending: false, tierHandle: H(7) })).toBe('revealed');
  });

  it('names tiers and counts matches', () => {
    expect([0, 1, 2, 3, 4, 5].map(tierLabel)).toEqual(['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Master']);
    expect(tierLabel(9)).toBe('Tier 9');
    expect([0, 1, 2].map(matchesLabel)).toEqual(['No matches yet', '1 match', '2 matches']);
  });

  it('refuses to decrypt before the wallet has a rating', async () => {
    const signer = { getAddress: vi.fn(), signTypedData: vi.fn() };
    await expect(revealMyRating({} as never, signer, '0xabc', H(0))).rejects.toThrow('Join the ladder first');
    expect(signer.signTypedData).not.toHaveBeenCalled();
  });
});
