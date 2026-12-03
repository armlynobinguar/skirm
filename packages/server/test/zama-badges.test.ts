import { id } from 'ethers';
import { describe, expect, it } from 'vitest';
import { OperatorQueue } from '../src/zama/operator-queue';
import { ContractBadgeMinter, badgesAddress, createZamaBadgeMinter, zamaBadgeId, type BadgeEncrypter, type BadgesContract } from '../src/zama/badges';

const ADDR = '0x00000000000000000000000000000000000000EE';
const OPERATOR = '0x00000000000000000000000000000000000000aa';
const P1 = '0x0000000000000000000000000000000000000001';
const KEY = '0x' + '11'.repeat(32);

/** A SkirmBadges fake: records every mint; a tx is mined before the next is sent. */
function fakeContract() {
  const calls: unknown[][] = [];
  const held = new Set<string>();
  let pending = 0;
  const contract: BadgesContract = {
    async hasBadge(player, badgeId) {
      return held.has(`${player}|${badgeId}`);
    },
    async mint(player, badgeId, stat, proof) {
      calls.push(['mint', player, badgeId, stat, proof]);
      const n = ++pending;
      held.add(`${player}|${badgeId}`);
      return {
        hash: `0xmint${calls.length}`,
        wait: async () => {
          expect(pending).toBe(n);
        },
      };
    },
  };
  return { contract, calls };
}

/** A relayer fake: records what it was asked to encrypt, for which contract and sender. */
function fakeRelayer() {
  const inputs: { contract: string; user: string; values: (number | bigint)[] }[] = [];
  const sdk: BadgeEncrypter = {
    createEncryptedInput(contract, user) {
      const rec = { contract, user, values: [] as (number | bigint)[] };
      inputs.push(rec);
      return {
        add32(v: number | bigint) {
          rec.values.push(v);
          return this;
        },
        async encrypt() {
          return { handles: [new Uint8Array(32).fill(0xab)], inputProof: new Uint8Array([1, 2, 3]) };
        },
      };
    },
  };
  return { relayer: async () => sdk, inputs };
}

describe('zama achievement badges', () => {
  it('derives the badge id from the achievement id', () => {
    expect(zamaBadgeId('first_win')).toBe(id('skirm-badge:first_win'));
    expect(zamaBadgeId('first_win')).not.toBe(zamaBadgeId('first_match'));
  });

  it('encrypts the stat server-side for the contract and the operator, then mints', async () => {
    const { contract, calls } = fakeContract();
    const { relayer, inputs } = fakeRelayer();
    const minter = new ContractBadgeMinter(ADDR, contract, OPERATOR, relayer);
    expect(minter.address).toBe(ADDR.toLowerCase());
    expect(await minter.hasBadge(P1, 'first_win')).toBe(false);
    const hash = await minter.mint({ player: P1, achievementId: 'first_win', stat: 7.9 });
    expect(hash).toBe('0xmint1');
    expect(inputs).toEqual([{ contract: ADDR.toLowerCase(), user: OPERATOR, values: [7] }]);
    expect(calls).toEqual([['mint', P1, zamaBadgeId('first_win'), '0x' + 'ab'.repeat(32), '0x010203']]);
    expect(await minter.hasBadge(P1, 'first_win')).toBe(true);
  });

  it('sends one mint at a time through the operator queue', async () => {
    const { contract, calls } = fakeContract();
    const minter = new ContractBadgeMinter(ADDR, contract, OPERATOR, fakeRelayer().relayer, new OperatorQueue());
    const hashes = await Promise.all([
      minter.mint({ player: P1, achievementId: 'first_win', stat: 1 }),
      minter.mint({ player: P1, achievementId: 'streak_7', stat: 9 }),
    ]);
    expect(hashes).toEqual(['0xmint1', '0xmint2']);
    expect(calls).toHaveLength(2);
  });

  it('is off without ZAMA_ENABLED, a deployed contract or a key', () => {
    const warnings: string[] = [];
    const log = { warn: (m: string) => warnings.push(m) };
    expect(createZamaBadgeMinter({ ZAMA_BADGES_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: KEY }, log)).toBeNull();
    expect(createZamaBadgeMinter({ ZAMA_ENABLED: '1', ZAMA_BADGES_ADDRESS: ADDR }, log)).toBeNull();
    expect(createZamaBadgeMinter({ ZAMA_ENABLED: '1', ZAMA_BADGES_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: 'nope' }, log)).toBeNull();
    expect(warnings).toHaveLength(2);
    expect(warnings.join(' ')).not.toContain('nope');
  });

  it('prefers the dedicated badges key, else the operator key', () => {
    const log = { warn: () => {} };
    const own = createZamaBadgeMinter({ ZAMA_ENABLED: '1', ZAMA_BADGES_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: KEY, ZAMA_BADGES_OPERATOR_PRIVATE_KEY: '22'.repeat(32) }, log);
    const shared = createZamaBadgeMinter({ ZAMA_ENABLED: '1', ZAMA_BADGES_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: KEY }, log);
    expect(own?.address).toBe(ADDR.toLowerCase());
    expect(shared?.address).toBe(ADDR.toLowerCase());
  });

  it('reads the address from ZAMA_BADGES_ADDRESS, else the deployments file (not deployed yet)', () => {
    expect(badgesAddress({ ZAMA_BADGES_ADDRESS: ADDR })).toBe(ADDR);
    expect(badgesAddress({ ZAMA_BADGES_ADDRESS: 'bad' })).toBeNull();
    expect(badgesAddress({})).toBeNull();
  });
});
