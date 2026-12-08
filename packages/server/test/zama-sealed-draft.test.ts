import { describe, expect, it } from 'vitest';
import { sealedMatchKey } from '../src/zama/sealed-match';
import {
  SealedDraftError,
  createSealedDraftReader,
  parseDraft,
  revealedDraftPicks,
  sealedDraftConfig,
  type SealedDraftState,
} from '../src/zama/sealed-draft';

const ALICE = '0x00000000000000000000000000000000000a11ce';
const BOB = '0x0000000000000000000000000000000000000b0b';
const ZERO = `0x${'0'.repeat(40)}`;

const revealed = (over: Partial<SealedDraftState> = {}): SealedDraftState => ({
  status: 'revealed',
  players: [ALICE, BOB],
  picked: [true, true],
  poolSizes: [3, 2],
  picks: 1,
  deadline: 1_800_000_000,
  revealed: [[2], [1]],
  ...over,
});

describe('sealedDraftConfig', () => {
  it('is off unless ZAMA_ENABLED is set, and reads the address override', () => {
    expect(sealedDraftConfig({}).enabled).toBe(false);
    expect(sealedDraftConfig({ ZAMA_ENABLED: '1', SEPOLIA_RPC_URL: 'https://rpc.example', ZAMA_DRAFT_ADDRESS: BOB })).toEqual({
      enabled: true,
      rpcUrl: 'https://rpc.example',
      draftAddress: BOB,
    });
    expect(sealedDraftConfig({ ZAMA_DRAFT_ADDRESS: 'nope' }).draftAddress).not.toBe('nope');
  });

  it('builds no reader when off or not deployed', () => {
    expect(createSealedDraftReader({ enabled: false, rpcUrl: 'http://x', draftAddress: BOB })).toBeNull();
    expect(createSealedDraftReader({ enabled: true, rpcUrl: 'http://x', draftAddress: null })).toBeNull();
    expect(createSealedDraftReader({ enabled: true, rpcUrl: 'http://x', draftAddress: BOB })).not.toBeNull();
  });

  it('keys a draft by the same on-chain id as the sealed match', () => {
    // The web hashes the off-chain match id the same way for both contracts.
    expect(sealedMatchKey('mat_1')).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

describe('parseDraft', () => {
  const raw = { players: [ALICE.toUpperCase().replace('0X', '0x'), ZERO], poolSizes: [3n, 2n], picks: 2n, deadline: 99n, status: 1n, picked: [true, false] };

  it('reads an open draft without plaintexts', () => {
    expect(parseDraft(raw, null)).toEqual({
      status: 'open',
      players: [ALICE, ZERO],
      picked: [true, false],
      poolSizes: [3, 2],
      picks: 2,
      deadline: 99,
      revealed: null,
    });
  });

  it('keeps only the draft pick count of each revealed side', () => {
    const s = parseDraft({ ...raw, status: 3n }, [
      [2n, 0n, 0n],
      [1n, 2n, 0n],
    ]);
    expect(s.status).toBe('revealed');
    expect(s.revealed).toEqual([
      [2, 0],
      [1, 2],
    ]);
  });
});

describe('revealedDraftPicks', () => {
  it('maps the revealed 1-based indexes to 0-based pool indexes', () => {
    expect(revealedDraftPicks(revealed(), 'A', ALICE, 3, 1)).toEqual([1]);
    expect(revealedDraftPicks(revealed(), 'B', BOB.toUpperCase().replace('0X', '0x'), 2, 1)).toEqual([0]);
  });

  it('drops passes, duplicates and out-of-range picks (defence in depth over the FHE rules)', () => {
    const s = revealed({ picks: 3, poolSizes: [3, 2], revealed: [[2, 2, 0], [5, 1, 3]] });
    expect(revealedDraftPicks(s, 'A', ALICE, 3, 3)).toEqual([1]);
    expect(revealedDraftPicks(s, 'B', BOB, 2, 3)).toEqual([0]);
  });

  it('gives a side that never picked no picks (the deadline passed for it)', () => {
    const s = revealed({ players: [ALICE, ZERO], picked: [true, false], revealed: [[3], [0]] });
    expect(revealedDraftPicks(s, 'B', BOB, 2, 1)).toEqual([]);
    expect(revealedDraftPicks(s, 'A', ALICE, 3, 1)).toEqual([2]);
  });

  it('refuses a draft not revealed yet, a seat held by someone else, and another pool', () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return e instanceof SealedDraftError ? e.code : 'other';
      }
      return 'none';
    };
    expect(code(() => revealedDraftPicks(revealed({ status: 'revealing', revealed: null }), 'A', ALICE, 3, 1))).toBe('not_revealed');
    expect(code(() => revealedDraftPicks(revealed(), 'A', BOB, 3, 1))).toBe('wrong_player');
    expect(code(() => revealedDraftPicks(revealed(), 'A', ALICE, 4, 1))).toBe('wrong_pool');
    expect(code(() => revealedDraftPicks(revealed(), 'A', ALICE, 3, 2))).toBe('wrong_pool');
  });
});
