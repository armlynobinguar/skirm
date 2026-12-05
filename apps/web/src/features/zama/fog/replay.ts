// The verified replay of a revealed Fog Skirm game, round by round. Pure.
//
// After a game ends, FogSkirm.finalizeGameReveal stores the KMS-verified plaintexts: both players'
// traps as planted, the vial column, both final tiles and every move. This module re-runs the
// contract's rules on them in the browser (@skirm/shared fog-skirm.ts, the step-for-step port of
// FogSkirm._resolve) and compares each round with what the chain published while the game was live
// (trap hit, vial carried, winner), then the final tiles and how the game ended. If every check
// passes, nothing in the game was decided off chain: the public outcomes follow from the sealed moves.
import {
  FOG_MAX_ROUNDS,
  FOG_NO_TILE,
  fogInitialState,
  fogSanitizeTrap,
  fogTile,
  fogVialTile,
  resolveFogRound,
  type FogOutcome,
  type FogSide,
  type FogState,
  type FogWinner,
} from '@skirm/shared';
import type { FogEndReason, FogRevealed } from './fog';

/** The board before round 1 (round 0) or right after round `round`. */
export interface FogFrame {
  round: number;
  state: FogState;
  /** The moves that led here (side 0, side 1); null for round 0. */
  moves: [number, number] | null;
  /** Which scouts hit a trap this round (and were sent home). */
  hits: [boolean, boolean];
  /** The outcome the browser computed from the revealed moves; null for round 0. */
  replayed: FogOutcome | null;
  /** The KMS-verified outcome the chain stored for this round; null for round 0 or a missing round. */
  chain: FogOutcome | null;
  /** null for round 0; otherwise whether replayed and chain agree. */
  match: boolean | null;
  /** What differs, in words (empty when it matches). */
  diff: string[];
}

export interface FogFinalCheck {
  ok: boolean;
  label: string;
  detail: string;
}

export interface FogVerifiedReplay {
  frames: FogFrame[];
  /** Final tiles: replayed vs revealed on chain. */
  finalTiles: FogFinalCheck;
  /** The round count and the ending (delivery, max rounds, timeout) agree with the replay. */
  ending: FogFinalCheck;
  /** Every round, the final tiles and the ending match. */
  allOk: boolean;
}

/** The public record a replay is checked against (FogSkirm.getGame + outcome per round). */
export interface FogPublicRecord {
  outcomes: readonly FogOutcome[];
  winner: FogWinner;
  endReason: FogEndReason;
}

const yesNo = (b: boolean) => (b ? 'yes' : 'no');

/** The fields where two round outcomes disagree, in words. */
export function outcomeDiff(replayed: FogOutcome | null, chain: FogOutcome | null): string[] {
  if (!replayed) return ['no move revealed for this round'];
  if (!chain) return ['the chain has no outcome for this round'];
  const out: string[] = [];
  if (replayed.trapHit !== chain.trapHit) out.push(`trap hit: replay ${yesNo(replayed.trapHit)}, chain ${yesNo(chain.trapHit)}`);
  if (replayed.vialTaken !== chain.vialTaken) out.push(`vial carried: replay ${yesNo(replayed.vialTaken)}, chain ${yesNo(chain.vialTaken)}`);
  if (replayed.winner !== chain.winner) out.push(`winner: replay ${replayed.winner}, chain ${chain.winner}`);
  return out;
}

/**
 * Replays a revealed game and checks it against the chain. Every revealed round is replayed (even
 * past a delivery, so a record that kept going after someone won is caught as a mismatch).
 */
export function verifyFogReplay(revealed: FogRevealed, record: FogPublicRecord): FogVerifiedReplay {
  const initial = fogInitialState(revealed.traps, revealed.vialCol);
  const frames: FogFrame[] = [{ round: 0, state: initial, moves: null, hits: [false, false], replayed: null, chain: null, match: null, diff: [] }];
  const rounds = Math.max(revealed.moves.length, record.outcomes.length);
  let state = initial;
  for (let i = 0; i < rounds; i++) {
    const moves = revealed.moves[i];
    const chain = record.outcomes[i] ?? null;
    if (!moves) {
      frames.push({ round: i + 1, state, moves: null, hits: [false, false], replayed: null, chain, match: false, diff: outcomeDiff(null, chain) });
      continue;
    }
    const r = resolveFogRound(state, moves);
    state = r.state;
    const diff = outcomeDiff(r.outcome, chain);
    frames.push({
      round: i + 1,
      state,
      moves: [moves[0], moves[1]],
      hits: [r.private[0].hit, r.private[1].hit],
      replayed: r.outcome,
      chain,
      match: diff.length === 0,
      diff,
    });
  }

  const tiles = [fogTile(state.pos[0]), fogTile(state.pos[1])] as const;
  const finalOk = tiles[0] === revealed.finalTiles[0] && tiles[1] === revealed.finalTiles[1];
  const finalTiles: FogFinalCheck = {
    ok: finalOk,
    label: finalOk ? 'Final tiles match the chain' : 'Final tiles differ from the chain',
    detail: `replay ${tiles[0]} / ${tiles[1]}, chain ${revealed.finalTiles[0]} / ${revealed.finalTiles[1]}`,
  };
  const ending = checkEnding(frames, record);
  const roundsOk = frames.every((f) => f.match !== false);
  return { frames, finalTiles, ending, allOk: roundsOk && finalOk && ending.ok };
}

/** The ending the replay implies, against getGame's winner and end reason. */
function checkEnding(frames: readonly FogFrame[], record: FogPublicRecord): FogFinalCheck {
  const played = frames.slice(1);
  const firstWin = played.find((f) => f.replayed && f.replayed.winner !== 0);
  const n = played.length;
  switch (record.endReason) {
    case 'delivered': {
      const ok = !!firstWin && firstWin.round === n && firstWin.replayed!.winner === record.winner;
      return {
        ok,
        label: 'Ended on a delivery',
        detail: firstWin ? `replay: side ${firstWin.replayed!.winner} delivers in round ${firstWin.round} of ${n}; chain: side ${record.winner}` : 'the replay has no delivery',
      };
    }
    case 'max_rounds': {
      const ok = !firstWin && n === FOG_MAX_ROUNDS && record.winner === 0;
      return {
        ok,
        label: `Draw after ${FOG_MAX_ROUNDS} rounds`,
        detail: firstWin ? `the replay has a delivery in round ${firstWin.round}` : `${n} rounds replayed, no delivery`,
      };
    }
    case 'timeout': {
      // The clock decides a timeout (the side that moved in the unfinished round wins), and that
      // round's move is never revealed. What the replay can check: nobody delivered before it.
      const ok = !firstWin && n < FOG_MAX_ROUNDS;
      return {
        ok,
        label: 'Ended on the move clock',
        detail: ok
          ? `${n} rounds replayed with no delivery; the chain awarded ${record.winner === 0 ? 'a draw' : `side ${record.winner}`} by timeout`
          : firstWin
            ? `the replay has a delivery in round ${firstWin.round}, so the game should not have timed out`
            : `${n} rounds: the game should have ended on max rounds`,
      };
    }
    default:
      return { ok: false, label: 'The game has not ended', detail: `end reason: ${record.endReason}` };
  }
}

/** What one tile holds in a neutral (both-sides) view of a frame. */
export interface FogTileContents {
  tile: number;
  /** Scouts standing here. */
  scouts: FogSide[];
  /** The scout here that carries the vial, if any. */
  carrier: FogSide | null;
  /** Traps planted here, by owner, and whether they are still live. */
  traps: { owner: FogSide; live: boolean }[];
  /** The vial lies here, uncarried. */
  vial: boolean;
}

/** The planted traps (sanitized) and live state per tile for one frame. Pure. */
export function frameTiles(frame: FogFrame, revealed: Pick<FogRevealed, 'traps' | 'vialCol'>): Map<number, FogTileContents> {
  const out = new Map<number, FogTileContents>();
  const at = (tile: number) => {
    let c = out.get(tile);
    if (!c) {
      c = { tile, scouts: [], carrier: null, traps: [], vial: false };
      out.set(tile, c);
    }
    return c;
  };
  const { state } = frame;
  for (const owner of [0, 1] as const) {
    const live = [...state.traps[owner]];
    for (const raw of revealed.traps[owner]) {
      const t = fogSanitizeTrap(owner, raw);
      if (t === FOG_NO_TILE) continue; // planted off its band: inert, never on the board
      const k = live.indexOf(t);
      if (k >= 0) live[k] = FOG_NO_TILE; // two traps on one tile: each one counts once
      at(t).traps.push({ owner, live: k >= 0 });
    }
  }
  for (const side of [0, 1] as const) {
    const c = at(fogTile(state.pos[side]));
    c.scouts.push(side);
    if (state.carrying[side]) c.carrier = side;
  }
  if (!state.carrying[0] && !state.carrying[1]) at(fogVialTile(revealed.vialCol)).vial = true;
  return out;
}
