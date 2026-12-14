'use client';
// The Fog lobby's list of recent games, read from FogSkirm over the public RPC (no wallet needed):
// "Watch" opens a live game as a spectator, "Replay" a finished, revealed one with its verified replay.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { routes } from '@/lib/routes';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import type { FogGame } from './fog';
import { onchainActivityUrl, gameLinks, recentGames, type FogWatchApi } from './watch';
import s from './fog.module.css';

function statusText(g: FogGame): string {
  if (g.status === 'waiting') return 'open seat';
  if (g.status === 'playing') return `round ${g.round}`;
  if (g.status === 'cancelled') return 'called off';
  const who = g.winner === 0 ? 'draw' : `side ${g.winner} won`;
  return g.revealed ? `${who} · revealed` : `${who} · reveal pending`;
}

export function FogRecent({
  api,
  limit = 8,
}: {
  api: Pick<FogWatchApi, 'read' | 'nextGameId'>;
  limit?: number;
}) {
  const [games, setGames] = useState<FogGame[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void recentGames(api, limit).then(
      (g) => live && setGames(g),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [api, limit]);

  return (
    <section className={`sk-panel ${s.panel}`} data-testid="fog-recent">
      <span className="sk-kick">Recent games · watch or replay</span>
      {error ? <p className={s.error}>{error}</p> : null}
      {!games && !error ? <p className={s.note}>Reading recent games from Sepolia…</p> : null}
      {games && games.length === 0 ? (
        <p className={s.note}>No games yet. Create the first one.</p>
      ) : null}
      {games && games.length > 0 ? (
        <ul className={s.checks}>
          {games.map((g) => {
            const links = gameLinks(g);
            const id = String(g.id);
            return (
              <li key={id} className={s.row} data-testid={`fog-recent-${id}`}>
                <span className="sk-mono">#{id}</span>{' '}
                <span className={s.note}>{statusText(g)}</span>
                {links.watch ? (
                  <Link
                    href={routes.fogWatch(id)}
                    className={s.linkish}
                    data-testid={`fog-watch-${id}`}
                  >
                    Watch
                  </Link>
                ) : null}
                {links.replay ? (
                  <Link
                    href={routes.fogWatch(id)}
                    className={s.linkish}
                    data-testid={`fog-replay-${id}`}
                  >
                    Replay
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <p className={s.note}>
        Every game is public on Sepolia.{' '}
        <a href={onchainActivityUrl()} className={s.linkish} target="_blank" rel="noreferrer">
          See all on-chain activity
        </a>
      </p>
    </section>
  );
}
