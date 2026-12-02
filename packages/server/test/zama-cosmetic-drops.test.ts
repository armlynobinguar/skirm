import { DROP_POOL, dropSource } from '@skirm/shared';
import { id as keccakUtf8 } from 'ethers';
import { describe, expect, it } from 'vitest';
import {
  ContractDropGranter,
  createDropGranter,
  createDropsReader,
  dropIdFor,
  dropsAddress,
  fulfilDrop,
  fulfilledDrops,
  isDropId,
  parseChainDrop,
  type ChainDrop,
  type DropCosmetics,
  type DropsContract,
} from '../src/zama/cosmetic-drops';

const ADDR = '0x00000000000000000000000000000000000000dd';
const PLAYER = '0x00000000000000000000000000000000000000aB';
const DROP = dropIdFor('acc_1', 5);

const chainDrop = (over: Partial<ChainDrop> = {}): ChainDrop => ({
  player: PLAYER.toLowerCase(),
  grantedAt: 1_700_000_000,
  status: 'claimed',
  roll: 230,
  rarity: 2,
  ...over,
});

function fakeCosmetics(rows: { itemId: string; source: string }[] = []) {
  const granted: [string, string, string][] = [];
  const repo: DropCosmetics = {
    async ownedRows() {
      return rows;
    },
    async grant(accountId, itemId, source) {
      granted.push([accountId, itemId, source]);
      rows.push({ itemId, source });
    },
  };
  return { repo, granted };
}

describe('cosmetic drop ids and records', () => {
  it('derives the id from the account and the milestone', () => {
    expect(DROP).toBe(keccakUtf8('skirm-drop:acc_1:ranked-wins:5'));
    expect(dropIdFor('acc_1', 10)).not.toBe(DROP);
    expect(isDropId(DROP)).toBe(true);
    expect(isDropId(`0x${'0'.repeat(64)}`)).toBe(false);
    expect(isDropId('0x12')).toBe(false);
  });

  it('parses getDrop', () => {
    expect(parseChainDrop({ player: PLAYER, grantedAt: 5n, status: 1n, roll: 0n, rarity: 0n })).toEqual({
      player: PLAYER.toLowerCase(),
      grantedAt: 5,
      status: 'sealed',
      roll: 0,
      rarity: 0,
    });
  });

  it('is off unless ZAMA_ENABLED and an address are set', () => {
    // Not deployed yet: no address in the deployments file.
    expect(dropsAddress({})).toBeNull();
    expect(createDropsReader({ ZAMA_ENABLED: '1' })).toBeNull();
    expect(createDropsReader({ ZAMA_DROPS_ADDRESS: ADDR })).toBeNull();
    expect(createDropsReader({ ZAMA_ENABLED: '1', ZAMA_DROPS_ADDRESS: ADDR })?.address).toBe(ADDR);
    const warns: string[] = [];
    const log = { warn: (m: string) => warns.push(m) };
    expect(createDropGranter({ ZAMA_ENABLED: '1', ZAMA_DROPS_ADDRESS: ADDR }, log)).toBeNull();
    expect(createDropGranter({ ZAMA_ENABLED: '1', ZAMA_DROPS_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: 'nope' }, log)).toBeNull();
    expect(warns).toHaveLength(2);
    expect(warns.join(' ')).not.toContain('nope');
    expect(createDropGranter({ ZAMA_ENABLED: '1', ZAMA_DROPS_ADDRESS: ADDR, ZAMA_OPERATOR_PRIVATE_KEY: '11'.repeat(32) }, log)).not.toBeNull();
  });
});

describe('granting', () => {
  it('checks for a known drop and sends one grant at a time', async () => {
    const calls: unknown[][] = [];
    let status = 0n;
    const contract: DropsContract = {
      async getDrop() {
        return { player: PLAYER, grantedAt: 0n, status, roll: 0n, rarity: 0n };
      },
      async grant(id, player) {
        calls.push(['grant', id, player]);
        status = 1n;
        return { hash: '0xgrant', wait: async () => undefined };
      },
    };
    const g = new ContractDropGranter(contract);
    expect(await g.exists(DROP)).toBe(false);
    expect(await g.grant(DROP, PLAYER)).toBe('0xgrant');
    expect(await g.exists(DROP)).toBe(true);
    expect(calls).toEqual([['grant', DROP, PLAYER]]);
  });
});

describe('fulfilment', () => {
  const reader = (d: ChainDrop) => ({ address: ADDR, getDrop: async () => d });
  const input = { accountId: 'acc_1', evmAddress: PLAYER, dropId: DROP };

  it('grants an item of the claimed rarity once, recorded with the drop as its source', async () => {
    const { repo, granted } = fakeCosmetics();
    const first = await fulfilDrop(reader(chainDrop()), repo, input);
    expect(first).toMatchObject({ ok: true, rarity: 2, roll: 230, already: false });
    const itemId = first.ok ? first.itemId : null;
    expect(DROP_POOL[2]).toContain(itemId);
    expect(granted).toEqual([['acc_1', itemId, dropSource(DROP)]]);
    const again = await fulfilDrop(reader(chainDrop()), repo, input);
    expect(again).toMatchObject({ ok: true, itemId, already: true });
    expect(granted).toHaveLength(1);
  });

  it('skips items the player owns', async () => {
    const owned = DROP_POOL[2]!.slice(0, 2).map((itemId) => ({ itemId, source: 'purchase' }));
    const { repo } = fakeCosmetics(owned);
    const res = await fulfilDrop(reader(chainDrop()), repo, input);
    expect(res.ok && res.itemId).toBe(DROP_POOL[2]![2]);
  });

  it('refuses an unknown, sealed or opening drop, and someone else’s', async () => {
    const { repo, granted } = fakeCosmetics();
    expect(await fulfilDrop(reader(chainDrop({ status: 'none' })), repo, input)).toMatchObject({ ok: false, error: 'unknown_drop' });
    expect(await fulfilDrop(reader(chainDrop({ status: 'sealed' })), repo, input)).toMatchObject({ ok: false, error: 'not_claimed' });
    expect(await fulfilDrop(reader(chainDrop({ status: 'opening' })), repo, input)).toMatchObject({ ok: false, error: 'not_claimed' });
    expect(await fulfilDrop(reader(chainDrop({ player: '0x' + '1'.repeat(40) })), repo, input)).toMatchObject({ ok: false, error: 'not_your_drop' });
    expect(granted).toEqual([]);
  });

  it('lists what each fulfilled drop gave', () => {
    expect(
      fulfilledDrops([
        { itemId: 'skin_ember', source: dropSource(DROP) },
        { itemId: 'hair_violet', source: 'purchase' },
      ]),
    ).toEqual({ [DROP.toLowerCase()]: 'skin_ember' });
  });
});
