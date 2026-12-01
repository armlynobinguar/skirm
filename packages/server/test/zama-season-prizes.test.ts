import { describe, expect, it } from 'vitest';
import { OperatorQueue } from '../src/zama/operator-queue';
import { ContractSeasonPrizesOperator, createSeasonPrizesOperator, prizesAddress, type PrizesContract } from '../src/zama/season-prizes';

const ADDR = '0x00000000000000000000000000000000000000EE';
const P1 = '0x0000000000000000000000000000000000000001';
const P2 = '0x0000000000000000000000000000000000000002';
const ZERO = '0x0000000000000000000000000000000000000000';

/** A SeasonPrizes fake: records every call. */
function fakeContract() {
  const calls: unknown[][] = [];
  let pending = 0;
  const contract: PrizesContract = {
    async getSeason() {
      return { paid: true, contributions: 4n, winners: 2n };
    },
    async splits() {
      return [3000n, 2000n, 1500n];
    },
    payout: (s, winners) => {
      calls.push(['payout', s, winners]);
      const n = ++pending;
      return Promise.resolve({
        hash: `0xpayout${s}`,
        wait: async () => {
          // A tx is mined before the next one is sent (the operator serializes its nonce use).
          expect(pending).toBe(n);
        },
      });
    },
  };
  return { contract, calls };
}

describe('season prizes operator', () => {
  it('reads the public season record and the number of paid places', async () => {
    const op = new ContractSeasonPrizesOperator(ADDR, fakeContract().contract);
    expect(op.address).toBe(ADDR.toLowerCase());
    expect(await op.places()).toBe(3);
    expect(await op.season(4)).toEqual({ paid: true, contributions: 4, winners: 2 });
  });

  it('posts the standings best first, an unlinked place as the zero address, one transaction at a time', async () => {
    const { contract, calls } = fakeContract();
    const op = new ContractSeasonPrizesOperator(ADDR, contract, new OperatorQueue());
    const hashes = await Promise.all([op.payout(3, [P1, null, P2]), op.payout(4, [])]);
    expect(hashes).toEqual(['0xpayout3', '0xpayout4']);
    expect(calls).toEqual([
      ['payout', 3n, [P1, ZERO, P2]],
      ['payout', 4n, []],
    ]);
  });

  it('is off without ZAMA_ENABLED, without an address, or without a valid key (never logging the key)', () => {
    const lines: string[] = [];
    const log = { warn: (m: string) => lines.push(m) };
    // Not deployed yet: the deployments file has no SeasonPrizes address, so even with everything else set it is a no-op.
    expect(prizesAddress({})).toBeNull();
    const key = '0x' + '1'.repeat(64);
    expect(createSeasonPrizesOperator({ ZAMA_ENABLED: '1', ZAMA_OPERATOR_PRIVATE_KEY: key }, log)).toBeNull();
    expect(prizesAddress({ ZAMA_PRIZES_ADDRESS: 'nope' })).toBeNull();
    expect(prizesAddress({ ZAMA_PRIZES_ADDRESS: ADDR })).toBe(ADDR);
    expect(createSeasonPrizesOperator({ ZAMA_PRIZES_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: key }, log)).toBeNull();
    expect(createSeasonPrizesOperator({ ZAMA_ENABLED: '1', ZAMA_PRIZES_ADDRESS: ADDR }, log)).toBeNull();
    expect(createSeasonPrizesOperator({ ZAMA_ENABLED: '1', ZAMA_PRIZES_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: 'secret-ish' }, log)).toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines.join(' ')).not.toContain('secret-ish');
    expect(createSeasonPrizesOperator({ ZAMA_ENABLED: '1', ZAMA_PRIZES_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: key }, log)).not.toBeNull();
  });
});
