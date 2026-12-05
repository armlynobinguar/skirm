import { id } from 'ethers';
import { describe, expect, it } from 'vitest';
import { sealedMatchKey } from '../src/zama/sealed-match';
import { ContractRoyaltyOperator, createRoyaltyOperator, royaltiesAddress, skillRefOf, type RoyaltyContract } from '../src/zama/skill-royalties';

const ADDR = '0x00000000000000000000000000000000000000ee';
const W1 = '0x0000000000000000000000000000000000000001';
const W2 = '0x0000000000000000000000000000000000000002';

function fakeContract(done = false) {
  const calls: unknown[][] = [];
  let pending = 0;
  const contract: RoyaltyContract = {
    async matchAccrued(k) {
      calls.push(['matchAccrued', k]);
      return done;
    },
    accrue(k, items) {
      calls.push(['accrue', k, items]);
      const n = ++pending;
      return Promise.resolve({
        hash: `0xaccrue${n}`,
        wait: async () => {
          // Mined before the next send: the operator queue serializes nonces.
          expect(pending).toBe(n);
        },
      });
    },
  };
  return { contract, calls };
}

describe('skill royalties operator', () => {
  it('uses the skill reference SkillAuction uses', () => {
    expect(skillRefOf('skl_a', 3)).toBe(id('skirm-skill:skl_a:3'));
  });

  it('sends one accrue per match, keyed like SkirmMatch, with each skill reference and tier', async () => {
    const { contract, calls } = fakeContract();
    const op = new ContractRoyaltyOperator(contract);
    expect(await op.accrued('mat_1')).toBe(false);
    const hash = await op.accrue('mat_1', [
      { writer: W1, skillId: 'skl_a', version: 1, tier: 0 },
      { writer: W2, skillId: 'skl_b', version: 2, tier: 0 },
    ]);
    expect(hash).toBe('0xaccrue1');
    expect(calls[1]).toEqual([
      'accrue',
      sealedMatchKey('mat_1'),
      [
        { writer: W1, skillRef: skillRefOf('skl_a', 1), tier: 0 },
        { writer: W2, skillRef: skillRefOf('skl_b', 2), tier: 0 },
      ],
    ]);
  });

  it('runs concurrent accruals one transaction at a time', async () => {
    const { contract, calls } = fakeContract();
    const op = new ContractRoyaltyOperator(contract);
    await Promise.all([op.accrue('m1', [{ writer: W1, skillId: 's', version: 1, tier: 0 }]), op.accrue('m2', [{ writer: W1, skillId: 's', version: 1, tier: 1 }])]);
    expect(calls.filter((c) => c[0] === 'accrue')).toHaveLength(2);
  });

  it('is off without ZAMA_ENABLED, a deployed contract or a valid key, and never logs the key', () => {
    const lines: string[] = [];
    const log = { warn: (m: string) => lines.push(m) };
    // Not deployed yet: no address in the deployments file and no override.
    expect(royaltiesAddress({})).toBeNull();
    expect(createRoyaltyOperator({ ZAMA_ENABLED: '1', ZAMA_OPERATOR_PRIVATE_KEY: '0x' + '1'.repeat(64) }, log)).toBeNull();
    expect(createRoyaltyOperator({ ZAMA_ROYALTIES_ADDRESS: ADDR }, log)).toBeNull();
    expect(createRoyaltyOperator({ ZAMA_ENABLED: '1', ZAMA_ROYALTIES_ADDRESS: ADDR }, log)).toBeNull();
    expect(createRoyaltyOperator({ ZAMA_ENABLED: '1', ZAMA_ROYALTIES_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: 'secret-ish' }, log)).toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines.join(' ')).not.toContain('secret-ish');
    expect(royaltiesAddress({ ZAMA_ROYALTIES_ADDRESS: ADDR })).toBe(ADDR);
    expect(createRoyaltyOperator({ ZAMA_ENABLED: '1', ZAMA_ROYALTIES_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: '0x' + '1'.repeat(64) }, log)).not.toBeNull();
  });
});
