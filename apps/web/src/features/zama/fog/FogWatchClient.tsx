'use client';
// Builds the read-only FogSkirm client for /fog/<id> (the public Sepolia RPC, no wallet) and shows
// the spectator view or the replay. Code-split: ethers and the ABI load only in the browser.
import { useMemo } from 'react';
import { zamaConfig } from '@/lib/zama/config';
import { readOnlyRunner } from '@/features/zama/randomness/randomness';
import { FogWatch } from './FogWatch';
import { fogWatchApi } from './watch';
import s from './fog.module.css';

export function FogWatchClient({ gameId }: { gameId: bigint }) {
  const address = zamaConfig.contracts.fog;
  const api = useMemo(() => (address ? fogWatchApi(readOnlyRunner(), address) : null), [address]);
  if (!api) {
    return (
      <section className={`sk-panel ${s.panel}`} data-testid="fog-not-deployed">
        <p className={s.note}>
          FogSkirm is not deployed yet. Deploy packages/fhevm to Sepolia (DEPLOY_CONTRACTS=FogSkirm)
          or set NEXT_PUBLIC_ZAMA_FOG_ADDRESS.
        </p>
      </section>
    );
  }
  return <FogWatch gameId={gameId} api={api} />;
}
