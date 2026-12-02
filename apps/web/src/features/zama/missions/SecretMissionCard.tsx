'use client';
// Secret mission card (home hub, behind NEXT_PUBLIC_ZAMA_ENABLED).
//
// Today's mission shows its public type with "N = 🔒": N was drawn on chain under FHE and nobody can
// read it, the game server included. Every ranked match a player plays with a linked EVM address is
// checked against it on chain. "Check my progress 🔒" user-decrypts the player's own encrypted
// "completed" flag (only their wallet can). Once the day is over N and the number of players who
// completed it are revealed with a KMS proof, and a completed day's reward can be claimed.
import { Button } from '@skirm/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { SecretMissionBoard, SecretMissionView } from '@/lib/api/zamaTypes';
import { qk } from '@/lib/api/queries';
import { useApi } from '@/lib/services';
import { zamaConfig } from '@/lib/zama/config';
import { isZeroHandle, userDecrypt } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { connectEvmWallet, restoreEvmWallet, type EvmConnection } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { missionsAddress, readCompletedHandle, revealLine, untilReveal } from './missions';
import s from './missions.module.css';
import { useHideOnLock } from '@/features/zama/privacy/RevealSession';

export const secretMissionKey = ['zama', 'secret-mission'] as const;

type Progress = 'done' | 'not_yet' | 'no_matches';
type Busy = null | 'check' | 'claim';

function Today({ m, now }: { m: Extract<SecretMissionView, { set: true }>; now: number }) {
  const wait = untilReveal(m.endsAt, now);
  return (
    <>
      <p className={s.mission} data-testid="mission-title">
        {m.title}
      </p>
      <p className={s.note}>
        N is encrypted on chain: nobody can read it, the game server included. Ranked matches you play with a linked wallet count.
        {wait ? ` Revealed in ${wait}.` : ' The reveal is open.'}
      </p>
    </>
  );
}

export function SecretMissionCard() {
  const api = useApi();
  const qc = useQueryClient();
  const q = useQuery<SecretMissionBoard>({ queryKey: secretMissionKey, queryFn: () => api.secretMission(), retry: false, staleTime: 60_000 });
  const [conn, setConn] = useState<EvmConnection | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  // Lock (or an account / chain switch) hides what was decrypted here.
  useHideOnLock(() => setProgress(null));
  const [claimed, setClaimed] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    restoreEvmWallet()
      .then((c) => setConn(c))
      .catch(() => {});
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  if (q.isError || !q.data) return null;
  const { today, yesterday } = q.data;
  if (!today.set && !yesterday.set) return null;
  const line = revealLine(yesterday);

  const run = async (kind: Exclude<Busy, null>, fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const check = () =>
    run('check', async () => {
      if (!today.set) return;
      let c = conn;
      if (!c || c.chainId !== zamaConfig.chainId) {
        c = await connectEvmWallet();
        setConn(c);
      }
      const handle = await readCompletedHandle(c.provider, today.day, c.address);
      if (isZeroHandle(handle)) {
        setProgress('no_matches');
        return;
      }
      const instance = await getFhevmInstance(c.eip1193);
      const [v] = await userDecrypt(instance, c.signer, [{ handle, contractAddress: missionsAddress() }]);
      setProgress(v === true || v === 1n ? 'done' : 'not_yet');
    });

  const claim = () =>
    run('claim', async () => {
      const res = await api.claimSecretMission(yesterday.day);
      setClaimed(`+${res.rewardCredits} credits added to today's allowance.`);
      void qc.invalidateQueries({ queryKey: qk.quests });
    });

  return (
    <section aria-labelledby="zama-secret-mission" className={s.card} data-testid="zama-secret-mission">
      <div className={s.head}>
        <h2 id="zama-secret-mission" className={s.h2}>
          Secret mission 🔒
        </h2>
        <span className={s.chain}>FHE · Sepolia</span>
      </div>

      {today.set ? <Today m={today} now={now} /> : <p className={s.note}>Today&apos;s mission opens shortly.</p>}

      {today.set ? (
        <div className={s.actions}>
          <Button size="sm" icon="lock" loading={busy === 'check'} disabled={busy !== null} onClick={check} data-testid="mission-check">
            Check my progress 🔒
          </Button>
          {progress ? (
            <p className={s.status} role="status" data-testid="mission-progress">
              {progress === 'done'
                ? 'Completed. Only your wallet can see this.'
                : progress === 'not_yet'
                  ? 'Not yet. Only your wallet can see this.'
                  : 'No ranked match counted yet today.'}
            </p>
          ) : null}
        </div>
      ) : null}

      {line && yesterday.set ? (
        <>
          <p className={s.note}>Yesterday: {yesterday.title}</p>
          <p className={s.reveal} data-testid="mission-reveal">
            {line}
          </p>
          <div className={s.actions}>
            {claimed ? (
              <p className={s.status} role="status" data-testid="mission-claimed">
                {claimed}
              </p>
            ) : (
              <Button size="sm" variant="primary" icon="credits" loading={busy === 'claim'} disabled={busy !== null} onClick={claim} data-testid="mission-claim">
                Claim if I completed it
              </Button>
            )}
          </div>
        </>
      ) : null}

      {error ? (
        <p className={s.error} role="alert" data-testid="mission-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
