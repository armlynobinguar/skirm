'use client';
// "Reveal my data" / "🔓 Revealed for this session · Lock": the one place the player signs for user
// decryption. One signature (lib/zama/session) covers every skirm contract for the day, so every
// card's reveal (balance, own bid, own prediction, stake, fog view) then decrypts without a prompt.
// Lock forgets the key and hides what the cards revealed.
import { Button } from '@skirm/ui';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getFhevmInstance } from '@/lib/zama/relayer';
import {
  decryptSessionSnapshot,
  lockDecryptSession,
  lockOnWalletChange,
  openDecryptSession,
  peekDecryptSession,
  subscribeDecryptSession,
  type DecryptSession,
} from '@/lib/zama/session';
import { connectEvmWallet, getInjectedProvider } from '@/lib/zama/wallet';
import s from './privacy.module.css';

/** The open decrypt session (any account), or null; re-renders on Reveal, Lock and expiry. */
export function useDecryptSession(): DecryptSession | null {
  const session = useSyncExternalStore(subscribeDecryptSession, decryptSessionSnapshot, () => null);

  // Lock on account or chain switch while any card is on screen.
  useEffect(() => lockOnWalletChange(getInjectedProvider()), []);

  // Expire on time even if nothing else happens (peek drops it and notifies).
  useEffect(() => {
    if (!session) return;
    const ms = (session.startTimestamp + session.durationDays * 86_400 - 60) * 1000 - Date.now();
    const id = setTimeout(() => peekDecryptSession(), Math.max(0, Math.min(ms, 2 ** 31 - 1)));
    return () => clearTimeout(id);
  }, [session]);

  return session;
}

/** Calls `hide` when the session ends (Lock, expiry, account or chain switch). */
export function useHideOnLock(hide: () => void): void {
  const open = useDecryptSession() !== null;
  const was = useRef(open);
  const latest = useRef(hide);
  useEffect(() => {
    latest.current = hide;
  });
  useEffect(() => {
    if (was.current && !open) latest.current();
    was.current = open;
  }, [open]);
}

function message(e: unknown): string {
  const err = e as { code?: unknown; shortMessage?: unknown; message?: unknown } | null;
  if (err?.code === 4001 || err?.code === 'ACTION_REJECTED') return 'The signature was rejected in the wallet.';
  if (typeof err?.shortMessage === 'string') return err.shortMessage;
  if (typeof err?.message === 'string') return err.message;
  return 'Could not open a reveal session. Try again.';
}

export function RevealSession() {
  const session = useDecryptSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reveal = async () => {
    setBusy(true);
    setError(null);
    try {
      const conn = await connectEvmWallet();
      const instance = await getFhevmInstance(conn.eip1193);
      await openDecryptSession(instance, conn.signer, conn.address, conn.chainId);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={s.session} data-testid="zama-reveal-session" data-state={session ? 'open' : 'locked'}>
      {session ? (
        <span className={s.sessionOpen}>
          <span aria-hidden="true">🔓</span> Revealed for this session ·{' '}
          <button type="button" className={s.lock} onClick={lockDecryptSession} data-testid="zama-session-lock">
            Lock
          </button>
        </span>
      ) : (
        <Button size="sm" variant="ghost" icon="lock" loading={busy} disabled={busy} onClick={() => void reveal()} data-testid="zama-session-reveal">
          Reveal my data
        </Button>
      )}
      {error ? (
        <span className={s.sessionError} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
