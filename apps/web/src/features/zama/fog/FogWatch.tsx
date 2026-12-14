'use client';
// /fog/<id>: one Fog Skirm game for anyone, no wallet. While it is live, a spectator sees only what
// FogSkirm makes public (the header, whose turn it is, the clock and the KMS-verified round flags);
// every tile stays sealed fog. Once the game is over and its board revealed on chain, the same board
// becomes a round-by-round replay that re-runs the rules in this tab and marks each round "matches
// the chain" or flags the mismatch.
import { FOG_MAX_ROUNDS, type FogOutcome } from '@skirm/shared';
import { Button } from '@skirm/ui';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { routes } from '@/lib/routes';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { shortAddress } from '@/features/zama/credits/credits';
import { neutralCells } from './board';
import {
  FOG_POLL_MS,
  isOpenSeat,
  logEntries,
  secondsLeft,
  type FogGame,
  type FogRevealed,
} from './fog';
import { FogBoard } from './FogBoard';
import { frameTiles, verifyFogReplay, type FogFrame } from './replay';
import { onchainActivityUrl, fmtClock, spectatorContents, turnText, type FogWatchApi } from './watch';
import s from './fog.module.css';

const DIRS = ['stay', 'north', 'east', 'south', 'west'];
const dirName = (d: number) => DIRS[d] ?? `code ${d} (stays)`;

export interface FogWatchProps {
  gameId: bigint;
  api: FogWatchApi;
  pollMs?: number;
}

function Flags({ o }: { o: FogOutcome }) {
  return (
    <>
      {o.trapHit ? <span title="A scout hit a flood switch">💧 trap hit</span> : null}
      {o.vialTaken ? <span title="The vial is carried">⚗ vial carried</span> : null}
      {o.winner !== 0 ? <span>🏁 side {o.winner} delivers</span> : null}
      {!o.trapHit && !o.vialTaken && o.winner === 0 ? <span className={s.note}>quiet</span> : null}
    </>
  );
}

export function FogWatch({ gameId, api, pollMs = FOG_POLL_MS }: FogWatchProps) {
  const [game, setGame] = useState<FogGame | null>(null);
  const [outcomes, setOutcomes] = useState<FogOutcome[]>([]);
  const [revealed, setRevealed] = useState<FogRevealed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    try {
      setGame(await api.read(gameId));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [api, gameId]);

  // Poll the public header until the replay is loaded (then nothing changes any more).
  const done = revealed !== null;
  useEffect(() => {
    void refresh();
    if (done) return;
    const t = setInterval(() => void refresh(), pollMs);
    const clock = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      clearInterval(t);
      clearInterval(clock);
    };
  }, [refresh, pollMs, done]);

  // New public round outcomes (FogSkirm.outcome getter, KMS-verified on chain).
  const roundsPlayed = game?.roundsPlayed ?? 0;
  useEffect(() => {
    if (roundsPlayed <= outcomes.length) return;
    let live = true;
    void api.outcomes(gameId, roundsPlayed).then(
      (o) => live && setOutcomes(o),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [api, gameId, roundsPlayed, outcomes.length]);

  // The replay: only read once the chain says the board is revealed.
  const revealedOnChain = game?.status === 'ended' && game.revealed;
  useEffect(() => {
    if (!revealedOnChain || revealed) return;
    let live = true;
    void api.replay(gameId).then(
      (r) => live && setRevealed(r),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [api, gameId, revealedOnChain, revealed]);

  if (!game) {
    return (
      <section className={`sk-panel ${s.panel}`} data-testid="fog-watch-loading">
        <p className={error ? s.error : s.note}>
          {error ?? `Reading game #${gameId} from Sepolia…`}
        </p>
      </section>
    );
  }

  if (game.status === 'none' || game.status === 'cancelled') {
    return (
      <section className={`sk-panel ${s.panel}`} data-testid="fog-watch-missing">
        <p className={s.note}>
          {game.status === 'none'
            ? `There is no game #${gameId} on FogSkirm.`
            : `Game #${gameId} was called off before anyone joined.`}
        </p>
        <Link href={routes.fog()} className={s.linkish}>
          Back to the Fog lobby
        </Link>
      </section>
    );
  }

  const ready = revealed !== null && outcomes.length >= game.roundsPlayed;
  return ready ? (
    <FogReplayView game={game} revealed={revealed} outcomes={outcomes} />
  ) : (
    <FogSpectator game={game} outcomes={outcomes} now={now} error={error} />
  );
}

function Players({ game }: { game: FogGame }) {
  return (
    <p className={s.legend}>
      <span>
        <i className={`${s.key} ${s.keyMine}`} /> side 1{' '}
        <span className="sk-mono">{shortAddress(game.players[0])}</span>
      </span>
      <span>
        <i className={`${s.key} ${s.keyRival}`} /> side 2{' '}
        <span className="sk-mono">
          {isOpenSeat(game.players[1]) ? 'open seat' : shortAddress(game.players[1])}
        </span>
      </span>
    </p>
  );
}

function Footer({ gameId }: { gameId: bigint }) {
  return (
    <p className={s.row}>
      <Link href={routes.fog()} className={s.linkish}>
        Fog lobby
      </Link>
      <Link href={routes.fog(String(gameId))} className={s.linkish}>
        Open as a player
      </Link>
      <a href={onchainActivityUrl()} className={s.linkish} target="_blank" rel="noreferrer">
        All on-chain activity
      </a>
    </p>
  );
}

/** The live game as a spectator sees it: public facts only, sealed fog everywhere else. */
function FogSpectator({
  game,
  outcomes,
  now,
  error,
}: {
  game: FogGame;
  outcomes: FogOutcome[];
  now: number;
  error: string | null;
}) {
  const cells = useMemo(() => neutralCells(spectatorContents(game), { sealed: true }), [game]);
  const log = useMemo(() => logEntries(outcomes, null), [outcomes]);
  const left = secondsLeft(game.deadline, now);
  const ended = game.status === 'ended';
  const result = ended
    ? (game.winner === 0 ? 'Draw' : `Side ${game.winner} wins`) +
      (game.endReason === 'timeout'
        ? ' (timeout)'
        : game.endReason === 'max_rounds'
          ? ` after ${FOG_MAX_ROUNDS} rounds`
          : '')
    : null;
  return (
    <div className={s.play} data-testid="fog-watch">
      <section className={`sk-panel ${s.boardPanel}`}>
        <div className={s.head}>
          <span className="sk-kick">
            Game #{String(game.id)} · watching · round{' '}
            {Math.min(Math.max(game.round, 1), FOG_MAX_ROUNDS)}/{FOG_MAX_ROUNDS}
          </span>
          {game.status === 'playing' && !game.awaitingReveal ? (
            <span
              className={`sk-mono ${left < 60 ? s.hot : ''}`}
              role="timer"
              aria-label={`${left} seconds left to move`}
              data-testid="fog-watch-clock"
            >
              {fmtClock(left)}
            </span>
          ) : null}
        </div>
        <FogBoard cells={cells} mode="watch" label="The board as a spectator sees it" />
        <p className={s.note} data-testid="fog-sealed">
          🔒 Trap positions, scouts, moves and the vial are sealed under FHE until the game ends
          {ended ? ' and its reveal is published on chain.' : '.'} Only the round flags below are
          public.
        </p>
        <Players game={game} />
      </section>
      <aside className={s.side}>
        <section className={`sk-panel ${s.panel}`} aria-live="polite">
          {result ? (
            <p className={`sk-disp ${s.resultText}`} data-testid="fog-watch-result">
              {result}.
            </p>
          ) : null}
          <p className={s.lead} data-testid="fog-watch-turn">
            {ended
              ? 'Waiting for the reveal: a player’s client opens every hidden value with a KMS proof, then the replay unlocks here.'
              : turnText(game)}
          </p>
          {game.status === 'playing' ? (
            <p className={s.note}>
              Sealed this round: side 1 {game.moved[0] ? '✓' : '…'} · side 2{' '}
              {game.moved[1] ? '✓' : '…'}
            </p>
          ) : null}
        </section>
        <section className={`sk-panel ${s.panel}`} data-testid="fog-log">
          <span className="sk-kick">Round log · public, KMS-verified</span>
          {log.length === 0 ? <p className={s.note}>Nothing has surfaced yet.</p> : null}
          <ol className={s.log}>
            {log.map((e) => (
              <li key={e.round} className={s[`tone_${e.tone}`]}>
                <span className="sk-mono">R{e.round}</span> {e.text}
              </li>
            ))}
          </ol>
        </section>
        {error ? (
          <p className={s.error} role="alert">
            {error}
          </p>
        ) : null}
        <Footer gameId={game.id} />
      </aside>
    </div>
  );
}

/** The revealed game, round by round, re-computed in this tab and checked against the chain. */
function FogReplayView({
  game,
  revealed,
  outcomes,
}: {
  game: FogGame;
  revealed: FogRevealed;
  outcomes: FogOutcome[];
}) {
  const verified = useMemo(
    () =>
      verifyFogReplay(revealed, {
        outcomes: outcomes.slice(0, game.roundsPlayed),
        winner: game.winner,
        endReason: game.endReason,
      }),
    [revealed, outcomes, game],
  );
  const last = verified.frames.length - 1;
  const [at, setAt] = useState(last);
  const frame: FogFrame = verified.frames[Math.min(at, last)]!;
  const cells = useMemo(
    () => neutralCells(frameTiles(frame, revealed), { sealed: false }),
    [frame, revealed],
  );
  const mismatches = verified.frames.filter((f) => f.match === false).length;

  return (
    <div className={s.play} data-testid="fog-replay">
      <section className={`sk-panel ${s.boardPanel}`}>
        <div className={s.head}>
          <span className="sk-kick">
            Game #{String(game.id)} · replay ·{' '}
            {frame.round === 0 ? 'start' : `round ${frame.round}/${last}`}
          </span>
        </div>
        <FogBoard
          cells={cells}
          mode="replay"
          label={`The revealed board ${frame.round === 0 ? 'at the start' : `after round ${frame.round}`}`}
        />
        <div className={s.row}>
          <Button
            size="sm"
            variant="ghost"
            disabled={at === 0}
            onClick={() => setAt((a) => Math.max(0, a - 1))}
            data-testid="fog-replay-prev"
          >
            ◀ Prev
          </Button>
          <input
            type="range"
            min={0}
            max={last}
            value={Math.min(at, last)}
            onChange={(e) => setAt(Number(e.target.value))}
            aria-label="Round"
            data-testid="fog-replay-scrub"
            style={{ flex: 1 }}
          />
          <Button
            size="sm"
            variant="ghost"
            disabled={at >= last}
            onClick={() => setAt((a) => Math.min(last, a + 1))}
            data-testid="fog-replay-next"
          >
            Next ▶
          </Button>
        </div>
        <p className={s.legend}>
          <span>
            <i className={`${s.key} ${s.keyMine}`} /> side 1 scout
          </span>
          <span>
            <i className={`${s.key} ${s.keyRival}`} /> side 2 scout
          </span>
          <span>≈ flood switch (blue side 1, red side 2; struck through once spent)</span>
          <span>⚗ vial</span>
        </p>
        <Players game={game} />
      </section>

      <aside className={s.side}>
        <section
          className={`sk-panel ${s.panel} ${verified.allOk ? s.result : ''}`}
          data-testid="fog-replay-verdict"
        >
          <span className="sk-kick">Fairness proof</span>
          <p className={`sk-disp ${s.resultText} ${verified.allOk ? s.ok : s.bad}`}>
            {verified.allOk
              ? '✓ Every round matches the chain'
              : mismatches === 0
                ? '✗ The record disagrees with the replay'
                : `✗ ${mismatches} round${mismatches === 1 ? ' disagrees' : 's disagree'} with the replay`}
          </p>
          <p className={s.note}>
            This tab re-ran FogSkirm&apos;s rules on the revealed traps, vial and moves
            (KMS-verified on chain) and compared each round with the flags the chain published while
            the game was live. Nothing was decided off chain.
          </p>
          <ul className={s.checks}>
            {[verified.finalTiles, verified.ending].map((c) => (
              <li key={c.label} className={c.ok ? s.ok : s.bad} data-testid="fog-replay-final">
                <span aria-hidden="true">{c.ok ? '✓' : '✗'}</span> <strong>{c.label}</strong>{' '}
                <span className={s.note}>{c.detail}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className={`sk-panel ${s.panel}`} data-testid="fog-replay-round">
          {frame.round === 0 ? (
            <p className={s.lead}>
              The start: both traps of each side as planted, the vial on column {revealed.vialCol},
              scouts at home.
            </p>
          ) : (
            <>
              <span className="sk-kick">Round {frame.round}</span>
              <p className={s.note}>
                Moves: side 1 {dirName(frame.moves?.[0] ?? -1)}, side 2{' '}
                {dirName(frame.moves?.[1] ?? -1)}
                {frame.hits[0] ? ' · side 1 washed home' : ''}
                {frame.hits[1] ? ' · side 2 washed home' : ''}
              </p>
              <p className={s.row}>
                <span className="sk-mono">replay</span>{' '}
                {frame.replayed ? <Flags o={frame.replayed} /> : '—'}
              </p>
              <p className={s.row}>
                <span className="sk-mono">chain</span>{' '}
                {frame.chain ? <Flags o={frame.chain} /> : '—'}
              </p>
              <p className={frame.match ? s.ok : s.bad} data-testid="fog-replay-match">
                {frame.match ? '✓ matches the chain' : `✗ mismatch: ${frame.diff.join('; ')}`}
              </p>
            </>
          )}
        </section>

        <section className={`sk-panel ${s.panel}`}>
          <span className="sk-kick">Rounds</span>
          <ol className={s.checks} data-testid="fog-replay-rounds">
            {verified.frames.slice(1).map((f) => (
              <li key={f.round} className={f.match ? s.ok : s.bad}>
                <button
                  type="button"
                  className={s.linkish}
                  onClick={() => setAt(f.round)}
                  aria-current={f.round === frame.round ? 'step' : undefined}
                >
                  <span aria-hidden="true">{f.match ? '✓' : '✗'}</span> R{f.round}
                </button>{' '}
                {f.replayed ? <Flags o={f.replayed} /> : null}
              </li>
            ))}
          </ol>
        </section>
        <Footer gameId={game.id} />
      </aside>
    </div>
  );
}
