import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/zama/fhe', async (orig) => ({
  ...(await orig<typeof import('@/lib/zama/fhe')>()),
  publicDecrypt: vi.fn(async () => ({ values: [230n, 2n], abiEncodedClearValues: '0xclear', decryptionProof: '0xproof' })),
  userDecryptUint: vi.fn(async () => 3n),
}));

import { userDecryptUint } from '@/lib/zama/fhe';
import { openDrop, parseDrop, peekRarity, rarityLabel, rarityMatchesTable, readMyDrops, type ChainDrop, type DropsApi } from './drops';
import { winsToNextDrop } from './DropsShelf';

const ID = `0x${'ab'.repeat(32)}` as const;
const ID2 = `0x${'cd'.repeat(32)}` as const;
const ROLL = `0x${'01'.repeat(32)}` as const;
const RARITY = `0x${'02'.repeat(32)}` as const;
const PLAYER = '0x00000000000000000000000000000000000000aa';
const fast = { polls: 3, pollMs: 0 };

function fakeApi(status: ChainDrop['status'] = 'sealed') {
  const calls: string[] = [];
  const d: ChainDrop = { id: ID, player: PLAYER, grantedAt: 100, status, roll: 0, rarity: 0 };
  const api: DropsApi = {
    address: '0x00000000000000000000000000000000000000dd',
    dropsOf: async () => [ID, ID2],
    get: async (id) => ({ ...d, id }),
    rarityHandle: async () => RARITY,
    claimHandles: async () => [ROLL, RARITY],
    claim: async () => {
      calls.push('claim');
      d.status = 'opening';
      return '0xc';
    },
    finalizeClaim: async (_id, values, proof) => {
      calls.push(`finalize ${values} ${proof}`);
      Object.assign(d, { status: 'claimed', roll: 230, rarity: 2 });
      return '0xf';
    },
    txs: async () => ({ granted: '0xg', claimed: null }),
  };
  return { api, calls, d };
}

describe('cosmetic drops on chain', () => {
  it('parses getDrop', () => {
    expect(parseDrop(ID, { player: '0xAB', grantedAt: 5n, status: 3n, roll: 250n, rarity: 3n })).toEqual({
      id: ID,
      player: '0xab',
      grantedAt: 5,
      status: 'claimed',
      roll: 250,
      rarity: 3,
    });
  });

  it('lists the player’s drops newest first', async () => {
    const { api } = fakeApi();
    expect((await readMyDrops(api, PLAYER)).map((d) => d.id)).toEqual([ID2, ID]);
  });

  it('peeks with a user decrypt of the rarity handle, on the drops contract', async () => {
    const { api } = fakeApi();
    expect(await peekRarity({} as never, {} as never, api, ID)).toBe(3);
    expect(userDecryptUint).toHaveBeenCalledWith({}, {}, { handle: RARITY, contractAddress: api.address });
  });

  it('opens a sealed drop: claim, then finalize with the KMS proof', async () => {
    const { api, calls } = fakeApi();
    const d = await openDrop(api, {} as never, ID, fast);
    expect(calls).toEqual(['claim', 'finalize 0xclear 0xproof']);
    expect(d).toMatchObject({ status: 'claimed', roll: 230, rarity: 2 });
    expect(rarityMatchesTable(d)).toBe(true);
  });

  it('finishes a drop left opening without claiming again, and leaves a claimed one alone', async () => {
    const opening = fakeApi('opening');
    await openDrop(opening.api, {} as never, ID, fast);
    expect(opening.calls).toEqual(['finalize 0xclear 0xproof']);
    const done = fakeApi('claimed');
    await openDrop(done.api, {} as never, ID, fast);
    expect(done.calls).toEqual([]);
  });

  it('labels rarities, checks the table and counts wins to the next drop', () => {
    expect(rarityLabel(3)).toBe('Legendary');
    expect(rarityLabel(9)).toBe('Unknown');
    expect(rarityMatchesTable({ roll: 100, rarity: 1 })).toBe(false);
    expect([0, 1, 4, 5, 9].map(winsToNextDrop)).toEqual([5, 4, 1, 5, 1]);
  });
});
