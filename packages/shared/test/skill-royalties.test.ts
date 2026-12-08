import { describe, expect, it } from 'vitest';
import { ROYALTY_DEFAULT_RATES, ROYALTY_JITTER, ROYALTY_MAX_BATCH, ROYALTY_TIERS, royaltyEarners, royaltyTierIndex } from '../src/skill-royalties';

const skill = (skillId: string, over: Partial<{ version: number; writerId: string; accountBound: boolean; status: string }> = {}) => ({
  skillId,
  version: over.version ?? 1,
  writerId: over.writerId ?? 'acc_writer',
  accountBound: over.accountBound ?? false,
  status: over.status ?? 'minted',
});

describe('skill royalties', () => {
  it('maps a ranked win to its tier', () => {
    expect(ROYALTY_TIERS[royaltyTierIndex(false)]).toBe('ranked');
    expect(ROYALTY_TIERS[royaltyTierIndex(true)]).toBe('sealed');
    expect(ROYALTY_DEFAULT_RATES).toHaveLength(ROYALTY_TIERS.length);
  });

  it('keeps the jitter a power of two (FHE.randEuint64 needs one)', () => {
    expect(ROYALTY_JITTER & (ROYALTY_JITTER - 1n)).toBe(0n);
  });

  it('pays minted skills of other writers, once per version', () => {
    const out = royaltyEarners(
      [skill('a'), skill('a'), skill('a', { version: 2 }), skill('b', { status: 'listed' })],
      'acc_winner',
    );
    expect(out.map((s) => `${s.skillId}:${s.version}`)).toEqual(['a:1', 'a:2', 'b:1']);
  });

  it('skips drafts, starter skills and the winner’s own skills', () => {
    const out = royaltyEarners(
      [skill('draft', { status: 'draft' }), skill('starter', { accountBound: true }), skill('mine', { writerId: 'acc_winner' }), skill('theirs')],
      'acc_winner',
    );
    expect(out.map((s) => s.skillId)).toEqual(['theirs']);
  });

  it('caps one match at the contract batch size', () => {
    const many = Array.from({ length: ROYALTY_MAX_BATCH + 3 }, (_, i) => skill(`s${i}`));
    expect(royaltyEarners(many, 'acc_winner')).toHaveLength(ROYALTY_MAX_BATCH);
  });
});
