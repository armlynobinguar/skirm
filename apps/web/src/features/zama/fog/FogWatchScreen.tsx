'use client';
// /fog/<id>: watch a live Fog Skirm game, or replay a finished one and check it against the chain.
// Public: no wallet. The game client is code-split and only loaded in the browser.
import dynamic from 'next/dynamic';
import { Skeleton } from '@/components/states/Skeleton';
import { parseGameId } from './fog';
import s from './fog.module.css';

const FogWatchClient = dynamic(() => import('./FogWatchClient').then((m) => m.FogWatchClient), {
  ssr: false,
  loading: () => <Skeleton rows={4} />,
});

export function FogWatchScreen({ gameId }: { gameId: string }) {
  const id = parseGameId(gameId);
  return (
    <div className={s.screen} data-testid="screen-fog-watch">
      <header className={s.hero}>
        <span className="sk-kick">Zama FHEVM · Sepolia · spectator</span>
        <h1 className={`sk-disp ${s.title}`}>Fog Skirm {id !== null ? `#${id}` : ''}</h1>
        <p className={s.lead}>
          Watch a game through the fog: you see what the chain makes public each round, nothing
          more. When it ends and the board is revealed, step through every round and check it
          against the chain.
        </p>
      </header>
      {id === null ? (
        <p className={s.error}>That is not a game id.</p>
      ) : (
        <FogWatchClient gameId={id} />
      )}
    </div>
  );
}
