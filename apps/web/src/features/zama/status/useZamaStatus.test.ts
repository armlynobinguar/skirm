import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZamaStatusSnapshot } from '@/lib/zama/status';
import { ZAMA_STATUS_POLL_MS, createZamaStatusStore } from './useZamaStatus';

vi.mock('@/lib/zama/config', () => ({ zamaConfig: { enabled: true, rpcUrl: '' } }));

function fakeDoc() {
  const listeners = new Set<() => void>();
  return {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    fire() {
      listeners.forEach((l) => l());
    },
    get count() {
      return listeners.size;
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('zama status store', () => {
  it('checks at once, then every 60 s only while the tab is visible', async () => {
    const doc = fakeDoc();
    const check = vi.fn(async (): Promise<ZamaStatusSnapshot> => ({ status: 'ok', checkedAt: Date.now(), services: [] }));
    const store = createZamaStatusStore({ check, doc: doc as unknown as Document });
    const seen = vi.fn();
    const off = store.subscribe(seen);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(store.get()?.status).toBe('ok');

    await vi.advanceTimersByTimeAsync(ZAMA_STATUS_POLL_MS);
    expect(check).toHaveBeenCalledTimes(2);

    doc.visibilityState = 'hidden';
    await vi.advanceTimersByTimeAsync(3 * ZAMA_STATUS_POLL_MS);
    expect(check).toHaveBeenCalledTimes(2);

    // Back after more than a minute: checked straight away.
    doc.visibilityState = 'visible';
    doc.fire();
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(3);

    off();
    expect(doc.count).toBe(0);
    await vi.advanceTimersByTimeAsync(5 * ZAMA_STATUS_POLL_MS);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('shares one poller between subscribers and keeps the last status when a check throws', async () => {
    const doc = fakeDoc();
    const check = vi
      .fn<() => Promise<ZamaStatusSnapshot>>()
      .mockResolvedValueOnce({ status: 'slow', checkedAt: Date.now(), services: [] })
      .mockRejectedValueOnce(new Error('offline'));
    const store = createZamaStatusStore({ check, doc: doc as unknown as Document });
    store.subscribe(() => {});
    store.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ZAMA_STATUS_POLL_MS);
    expect(check).toHaveBeenCalledTimes(2);
    expect(store.get()?.status).toBe('slow');
  });
});
