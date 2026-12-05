// The verified replay against hand-built games: every expected outcome below is worked out by hand
// from FogSkirm.sol's rules (move → traps → tag → pickup → delivery), not from the code under test.
import { FOG_MAX_ROUNDS, type FogOutcome } from '@skirm/shared';
import { describe, expect, it } from 'vitest';
import type { FogRevealed } from './fog';
import { frameTiles, outcomeDiff, verifyFogReplay, type FogPublicRecord } from './replay';

const N = 1; // north (row - 1)
const S = 3; // south (row + 1)
const W = 4; // west (col - 1)
const STAY = 0;

const o = (trapHit: boolean, vialTaken: boolean, winner: 0 | 1 | 2 = 0): FogOutcome => ({ trapHit, vialTaken, winner });
const quiet = o(false, false);

/**
 * Side 0 starts on tile 2, side 1 on tile 22; the vial lies on tile 12 (column 2). Side 0 walks
 * south 7 → 12 (picks the vial up), then north 7 → 2 and delivers in round 4. Side 1 stays home.
 * Side 1's traps (5, 6) and side 0's (15, 16) are never stepped on.
 */
const delivery: FogRevealed = {
  traps: [
    [15, 16],
    [5, 6],
  ],
  vialCol: 2,
  finalTiles: [2, 22],
  moves: [
    [S, STAY],
    [S, STAY],
    [N, STAY],
    [N, STAY],
  ],
};
const deliveryRecord: FogPublicRecord = { outcomes: [quiet, o(false, true), o(false, true), o(false, true, 1)], winner: 1, endReason: 'delivered' };

describe('verifyFogReplay', () => {
  it('replays a pickup and a delivery and matches the chain every round', () => {
    const v = verifyFogReplay(delivery, deliveryRecord);
    expect(v.frames).toHaveLength(5);
    expect(v.frames.slice(1).map((f) => f.match)).toEqual([true, true, true, true]);
    expect(v.frames[2]!.state.carrying).toEqual([true, false]); // picked up on tile 12
    expect(v.finalTiles.ok).toBe(true);
    expect(v.ending).toMatchObject({ ok: true, label: 'Ended on a delivery' });
    expect(v.allOk).toBe(true);
  });

  it('sends a scout home on a trap hit and spends the trap', () => {
    // Side 1 planted on 7 and 8. Side 0 steps on 7: washed home to 2, the trap is spent, so the
    // second step onto 7 is safe.
    const g: FogRevealed = { traps: [[15, 16], [7, 8]], vialCol: 0, finalTiles: [7, 22], moves: [[S, STAY], [S, STAY]] };
    const v = verifyFogReplay(g, { outcomes: [o(true, false), quiet], winner: 0, endReason: 'timeout' });
    expect(v.frames[1]!.hits).toEqual([true, false]);
    expect(v.frames[1]!.state.pos[0]).toEqual({ row: 0, col: 2 });
    expect(v.frames[1]!.state.traps[1]).toEqual([255, 8]);
    expect(v.frames[2]!.hits).toEqual([false, false]);
    expect(v.allOk).toBe(true);
    const tiles = frameTiles(v.frames[2]!, g);
    expect(tiles.get(7)).toMatchObject({ scouts: [0], traps: [{ owner: 1, live: false }] });
    expect(tiles.get(8)!.traps).toEqual([{ owner: 1, live: true }]);
  });

  it('drops the vial back on its tile when the carrier hits a trap', () => {
    // Side 0 takes the vial on 12 in round 2, then steps west onto side 1's trap on 11.
    const g: FogRevealed = { traps: [[15, 16], [11, 6]], vialCol: 2, finalTiles: [2, 22], moves: [[S, STAY], [S, STAY], [W, STAY]] };
    const v = verifyFogReplay(g, { outcomes: [quiet, o(false, true), o(true, false)], winner: 0, endReason: 'timeout' });
    expect(v.allOk).toBe(true);
    expect(v.frames[3]!.state.carrying).toEqual([false, false]);
    expect(frameTiles(v.frames[3]!, g).get(12)!.vial).toBe(true);
    expect(frameTiles(v.frames[2]!, g).get(12)).toMatchObject({ carrier: 0, vial: false });
  });

  it('knocks the vial loose when both scouts share a tile', () => {
    // Side 0 takes the vial on 12 in round 2 while side 1 waits on 17; in round 3 side 1 steps onto
    // 12: the tag knocks the vial loose and, with two scouts on the tile, nobody picks it up.
    const g: FogRevealed = { traps: [[18, 19], [5, 9]], vialCol: 2, finalTiles: [12, 12], moves: [[S, N], [S, STAY], [STAY, N]] };
    const v = verifyFogReplay(g, { outcomes: [quiet, o(false, true), quiet], winner: 0, endReason: 'timeout' });
    expect(v.allOk).toBe(true);
    expect(v.frames[2]!.state.carrying).toEqual([true, false]);
    expect(v.frames[3]!.state.carrying).toEqual([false, false]);
    expect(frameTiles(v.frames[3]!, g).get(12)).toMatchObject({ scouts: [0, 1], vial: true });
  });

  it('accepts a draw after max rounds', () => {
    const moves = Array.from({ length: FOG_MAX_ROUNDS }, () => [STAY, STAY] as [number, number]);
    const g: FogRevealed = { traps: [[15, 16], [5, 6]], vialCol: 4, finalTiles: [2, 22], moves };
    const ok = verifyFogReplay(g, { outcomes: moves.map(() => quiet), winner: 0, endReason: 'max_rounds' });
    expect(ok.ending).toMatchObject({ ok: true, label: `Draw after ${FOG_MAX_ROUNDS} rounds` });
    expect(ok.allOk).toBe(true);
    // A max-rounds ending after only 9 rounds is wrong.
    const short = { ...g, moves: moves.slice(1) };
    expect(verifyFogReplay(short, { outcomes: short.moves.map(() => quiet), winner: 0, endReason: 'max_rounds' }).ending.ok).toBe(false);
  });

  it('accepts a timeout with no delivery, and rejects one after a delivery', () => {
    const g: FogRevealed = { traps: [[15, 16], [5, 6]], vialCol: 1, finalTiles: [2, 22], moves: [[STAY, STAY]] };
    const v = verifyFogReplay(g, { outcomes: [quiet], winner: 2, endReason: 'timeout' });
    expect(v.ending.ok).toBe(true);
    expect(v.ending.detail).toMatch(/awarded side 2 by timeout/);
    const bad = verifyFogReplay(delivery, { ...deliveryRecord, endReason: 'timeout' });
    expect(bad.ending.ok).toBe(false);
    expect(bad.allOk).toBe(false);
  });

  it('ignores a trap planted outside its band (the contract made it inert)', () => {
    const g: FogRevealed = { traps: [[3, 16], [5, 20]], vialCol: 2, finalTiles: [2, 22], moves: [] };
    const tiles = frameTiles(verifyFogReplay(g, { outcomes: [], winner: 0, endReason: 'timeout' }).frames[0]!, g);
    expect(tiles.has(3)).toBe(false);
    expect(tiles.has(20)).toBe(false);
    expect(tiles.get(16)!.traps).toEqual([{ owner: 0, live: true }]);
    expect(tiles.get(12)!.vial).toBe(true);
    expect(tiles.get(2)!.scouts).toEqual([0]);
  });

  describe('mismatches', () => {
    it('flags a round whose public outcome differs from the replay', () => {
      const forged = { ...deliveryRecord, outcomes: [quiet, o(true, true), o(false, true), o(false, true, 1)] };
      const v = verifyFogReplay(delivery, forged);
      expect(v.frames[2]!.match).toBe(false);
      expect(v.frames[2]!.diff).toEqual(['trap hit: replay no, chain yes']);
      expect(v.frames[1]!.match).toBe(true);
      expect(v.allOk).toBe(false);
    });

    it('flags final tiles that differ from the replay', () => {
      const v = verifyFogReplay({ ...delivery, finalTiles: [7, 22] }, deliveryRecord);
      expect(v.finalTiles.ok).toBe(false);
      expect(v.finalTiles.detail).toBe('replay 2 / 22, chain 7 / 22');
      expect(v.allOk).toBe(false);
    });

    it('flags the wrong winner and rounds that kept going after a delivery', () => {
      expect(verifyFogReplay(delivery, { ...deliveryRecord, winner: 2 }).ending.ok).toBe(false);
      const extra: FogRevealed = { ...delivery, moves: [...delivery.moves, [STAY, STAY]] };
      const v = verifyFogReplay(extra, deliveryRecord);
      expect(v.frames[5]!.match).toBe(false);
      expect(v.frames[5]!.diff).toEqual(['the chain has no outcome for this round']);
      expect(v.ending.ok).toBe(false);
    });

    it('flags a round with no revealed move', () => {
      const v = verifyFogReplay({ ...delivery, moves: delivery.moves.slice(0, 3) }, deliveryRecord);
      expect(v.frames[4]!.match).toBe(false);
      expect(v.frames[4]!.diff).toEqual(['no move revealed for this round']);
    });
  });

  it('describes every differing field', () => {
    expect(outcomeDiff(o(false, false, 0), o(true, true, 2))).toEqual([
      'trap hit: replay no, chain yes',
      'vial carried: replay no, chain yes',
      'winner: replay 0, chain 2',
    ]);
    expect(outcomeDiff(quiet, quiet)).toEqual([]);
  });
});
