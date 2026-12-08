import { id } from 'ethers';
import { describe, expect, it, vi } from 'vitest';
import { revealRoyalties, royaltiesAddress, skillRef } from './royalties';

vi.mock('@/lib/zama/fhe', async (orig) => ({
  ...(await orig<typeof import('@/lib/zama/fhe')>()),
  userDecrypt: vi.fn(async (_i: unknown, _s: unknown, refs: { handle: string }[]) => refs.map((_, i) => BigInt((i + 1) * 1_000_000))),
}));

const H = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as `0x${string}`;

describe('royalties', () => {
  it('uses the skill reference the server accrues under', () => {
    expect(skillRef('skl_a', 3)).toBe(id('skirm-skill:skl_a:3'));
  });

  it('is off until SkillRoyalties has an address', () => {
    const base = { enabled: true, chainId: 1, rpcUrl: '', explorerUrl: '', contracts: { credits: null, match: null, fog: null, auction: null } };
    expect(royaltiesAddress(base)).toBeNull();
    expect(royaltiesAddress({ ...base, contracts: { ...base.contracts, royalties: '0x00000000000000000000000000000000000000bb' } })).toBe('0x00000000000000000000000000000000000000bb');
  });

  it('decrypts accrued, claimed and, when asked, one version’s earnings', async () => {
    const signer = { getAddress: async () => '0x1', signTypedData: async () => '0x' };
    expect(await revealRoyalties({} as never, signer, '0xc', { accrued: H(1), claimed: H(2), earned: null })).toEqual({ accrued: 1_000_000n, claimed: 2_000_000n, earned: null });
    expect(await revealRoyalties({} as never, signer, '0xc', { accrued: H(1), claimed: H(2), earned: H(3) })).toEqual({ accrued: 1_000_000n, claimed: 2_000_000n, earned: 3_000_000n });
  });
});
