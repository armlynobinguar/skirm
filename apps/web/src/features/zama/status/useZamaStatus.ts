'use client';
// The Zama network status, shared by the header chip and any confidential flow that wants to say
// "Network slow, retrying…" instead of a bare failure. One poller for the whole tab: it starts with
// the first subscriber, checks every 60 s while the tab is visible (a hidden tab makes no requests),
// checks at once when the tab comes back after a minute away, and stops with the last subscriber.
// Off (no requests, null status) unless NEXT_PUBLIC_ZAMA_ENABLED is on.
import type { ZamaCheckStatus } from '@skirm/shared';
import { useSyncExternalStore } from 'react';
import { config } from '@/lib/config';
import { zamaConfig } from '@/lib/zama/config';
import { checkZamaStatus, type ZamaStatusSnapshot } from '@/lib/zama/status';

/** How often the status is checked while the tab is visible. */
export const ZAMA_STATUS_POLL_MS = 60_000;

export interface ZamaStatusStore {
  get(): ZamaStatusSnapshot | null;
  subscribe(listener: () => void): () => void;
  /** Checks now (shares a check already running). */
  refresh(): Promise<void>;
}

export function createZamaStatusStore(opts: {
  check: () => Promise<ZamaStatusSnapshot>;
  intervalMs?: number;
  now?: () => number;
  doc?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
}): ZamaStatusStore {
  const interval = opts.intervalMs ?? ZAMA_STATUS_POLL_MS;
  const now = opts.now ?? Date.now;
  const doc = opts.doc ?? (typeof document === 'undefined' ? undefined : document);
  const listeners = new Set<() => void>();
  let snapshot: ZamaStatusSnapshot | null = null;
  let running: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  const visible = () => !doc || doc.visibilityState === 'visible';
  const refresh = () =>
    (running ??= opts
      .check()
      .then((s) => {
        snapshot = s;
        listeners.forEach((l) => l());
      })
      .catch(() => {})
      .finally(() => {
        running = null;
      }));
  const stale = () => !snapshot || now() - snapshot.checkedAt >= interval;
  const onVisibility = () => {
    if (visible() && stale()) void refresh();
  };

  return {
    get: () => snapshot,
    refresh,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        if (visible() && stale()) void refresh();
        timer = setInterval(() => {
          if (visible()) void refresh();
        }, interval);
        doc?.addEventListener('visibilitychange', onVisibility);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          clearInterval(timer);
          doc?.removeEventListener('visibilitychange', onVisibility);
        }
      };
    },
  };
}

let shared: ZamaStatusStore | null = null;

/** The tab's one store, probing the configured RPC, the SDK's relayer and the api. */
export function zamaStatusStore(): ZamaStatusStore {
  shared ??= createZamaStatusStore({
    check: () => checkZamaStatus({ fetch: (...a) => fetch(...a), rpcUrl: zamaConfig.rpcUrl, apiUrl: config.apiUrl }),
  });
  return shared;
}

const noop = () => () => {};
const none = () => null;

/** The latest snapshot (null before the first check, or with Zama off). */
export function useZamaStatus(store?: ZamaStatusStore): ZamaStatusSnapshot | null {
  const s = zamaConfig.enabled ? (store ?? zamaStatusStore()) : null;
  return useSyncExternalStore(s ? s.subscribe : noop, s ? s.get : none, none);
}

export interface ZamaNetwork {
  /** The overall status, null while unknown. */
  status: ZamaCheckStatus | null;
  /** True when slow or down: worth telling the player before a flow fails. */
  degraded: boolean;
  /**
   * A line for a flow in progress ("Network slow, retrying…"), or null when the network is fine.
   * Pass `busy` true while the flow is running.
   */
  notice(busy: boolean): string | null;
}

/**
 * The small hook for Zama flows: show a calm line while the network is slow or down instead of a
 * bare failure. It only reads the shared status; retrying stays with the flow.
 */
export function useZamaNetwork(store?: ZamaStatusStore): ZamaNetwork {
  const snap = useZamaStatus(store);
  const status = snap?.status ?? null;
  const degraded = status === 'slow' || status === 'down';
  return {
    status,
    degraded,
    notice: (busy) => {
      if (!degraded) return null;
      const who = snap?.services.find((s) => s.status === status);
      if (status === 'slow') return busy ? 'Network slow, retrying…' : `${who?.label ?? 'The Zama network'} is slow right now.`;
      return busy ? `${who?.label ?? 'The Zama network'} is down, still trying…` : `${who?.label ?? 'The Zama network'} is down right now. Try again in a minute.`;
    },
  };
}
