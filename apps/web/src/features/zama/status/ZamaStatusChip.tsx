'use client';
// The Zama status chip in the top bar, next to the account badge that names the network: "Zama ● OK",
// "● Slow" or "● Down". Pressing it opens a small dialog listing each service (Sepolia RPC, the Zama
// relayer, the KMS behind it, and the server's operator when the api reports it) with its status,
// round trip and what it affects. The status is always written out, never colour alone. Escape and a
// press outside close the dialog, and Escape hands focus back to the chip.
import type { ZamaCheckStatus } from '@skirm/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { STATUS_LABEL } from '@/lib/zama/status';
import { useZamaStatus, type ZamaStatusStore } from './useZamaStatus';
import s from './status.module.css';

const DOT: Record<ZamaCheckStatus | 'unknown', string> = { ok: s.ok!, slow: s.slow!, down: s.down!, unknown: s.unknown! };

function ago(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  return sec < 60 ? `${sec}s ago` : `${Math.round(sec / 60)} min ago`;
}

export function ZamaStatusChip({ store, now = Date.now }: { store?: ZamaStatusStore; now?: () => number }) {
  const snap = useZamaStatus(store);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const dialogId = useId();
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // Taken here, like the account card, so Escape does not also go Back.
      e.preventDefault();
      setOpen(false);
      button.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  const status = snap?.status ?? 'unknown';
  const word = snap ? STATUS_LABEL[snap.status] : 'Checking';

  return (
    <div className={s.root} ref={root} data-testid="zama-status">
      <button
        ref={button}
        type="button"
        className={`app-topbar-chip ${s.chip}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={dialogId}
        aria-label={`Zama network: ${word}`}
        title="Zama network status"
        data-status={status}
        data-testid="zama-status-chip"
        onClick={() => setOpen((o) => !o)}
      >
        <span className={s.name}>Zama</span>
        <i className={`${s.dot} ${DOT[status]}`} aria-hidden="true" />
        <span className={s.word}>{word}</span>
      </button>
      <div id={dialogId} role="dialog" aria-labelledby={titleId} className={s.panel} hidden={!open} data-testid="zama-status-panel">
        <h2 id={titleId} className={s.title}>
          Zama network
        </h2>
        {snap ? (
          <>
            <ul className={s.list}>
              {snap.services.map((svc) => (
                <li key={svc.id} className={s.item} data-testid={`zama-status-${svc.id}`}>
                  <div className={s.line}>
                    <i className={`${s.dot} ${DOT[svc.status]}`} aria-hidden="true" />
                    <span className={s.label}>{svc.label}</span>
                    <span className={s.state}>{STATUS_LABEL[svc.status]}</span>
                    {svc.latencyMs !== null ? <span className={s.ms}>{svc.latencyMs} ms</span> : null}
                  </div>
                  {svc.status !== 'ok' ? (
                    <p className={s.note}>
                      {svc.detail}. {svc.affects}.
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className={s.foot}>Checked {ago(now() - snap.checkedAt)}, every minute while this tab is open.</p>
          </>
        ) : (
          <p className={s.foot}>Checking the network…</p>
        )}
      </div>
    </div>
  );
}
