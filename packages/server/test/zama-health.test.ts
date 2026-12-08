// The server's Zama health view: probes mocked, the clock driven by hand.
import { ZAMA_HEALTH_THRESHOLDS } from '@skirm/shared';
import { describe, expect, it, vi } from 'vitest';
import { ZamaHealthMonitor, createZamaHealthMonitor, type ZamaHealthSources } from '../src/zama/health';

const T0 = Date.parse('2026-12-01T12:00:00Z');
const KEYURL = {
  response: {
    fhe_key_info: [{ fhe_public_key: { data_id: 'pk', urls: ['https://keys.example/pk'] } }],
    crs: { '2048': { data_id: 'crs', urls: ['https://keys.example/crs'] } },
  },
};
const ETH = 1_000_000_000_000_000_000n;

function sources(over: Partial<ZamaHealthSources> = {}): ZamaHealthSources {
  return {
    head: vi.fn(async () => ({ number: 9_000_000, timestamp: T0 / 1000 - 12 })),
    keyurl: vi.fn(async () => KEYURL),
    operator: { balance: vi.fn(async () => ETH), backlog: vi.fn(async () => 0) },
    ...over,
  };
}

describe('ZamaHealthMonitor', () => {
  it('reports every service ok on a healthy network', async () => {
    const m = new ZamaHealthMonitor(sources(), { now: () => T0 });
    const r = await m.report();
    expect(r).toEqual({
      status: 'ok',
      checkedAt: '2026-12-01T12:00:00.000Z',
      rpc: { status: 'ok', latencyMs: 0, blockNumber: 9_000_000, headAgeSec: 12 },
      relayer: { status: 'ok', latencyMs: 0, lastOkAt: '2026-12-01T12:00:00.000Z' },
      kms: { status: 'ok', latencyMs: null },
      operator: { status: 'ok', balance: 'ok', backlog: 0 },
    });
  });

  it('says low, never the amount, when the operator runs short, and counts its unmined transactions', async () => {
    const m = new ZamaHealthMonitor(
      sources({ operator: { balance: async () => ZAMA_HEALTH_THRESHOLDS.operator.lowBalanceWei - 1n, backlog: async () => 4 } }),
      { now: () => T0 },
    );
    const r = await m.report();
    expect(r.operator).toEqual({ status: 'slow', balance: 'low', backlog: 4 });
    expect(r.status).toBe('slow');
    expect(JSON.stringify(r)).not.toMatch(/0x[0-9a-f]{40}/i);
  });

  it('marks a stale head as slow and a failing relayer (and so the KMS) as down', async () => {
    const m = new ZamaHealthMonitor(
      sources({
        head: async () => ({ number: 1, timestamp: T0 / 1000 - ZAMA_HEALTH_THRESHOLDS.rpc.staleHeadSec - 5 }),
        keyurl: async () => {
          throw new Error('503');
        },
      }),
      { now: () => T0 },
    );
    const r = await m.report();
    expect(r.rpc.status).toBe('slow');
    expect(r.relayer).toEqual({ status: 'down', latencyMs: null, lastOkAt: null });
    expect(r.kms.status).toBe('down');
    expect(r.status).toBe('down');
  });

  it('times a slow relayer as slow and keeps the last time it answered', async () => {
    let now = T0;
    let delay = ZAMA_HEALTH_THRESHOLDS.relayer.slowMs + 500;
    let fail = false;
    const m = new ZamaHealthMonitor(
      sources({
        keyurl: async () => {
          now += delay;
          if (fail) throw new Error('down');
          return KEYURL;
        },
      }),
      { now: () => now, ttlMs: 30_000 },
    );
    const first = await m.report();
    expect(first.relayer.status).toBe('slow');
    expect(first.relayer.latencyMs).toBe(delay);
    const okAt = first.relayer.lastOkAt;
    expect(okAt).not.toBeNull();

    now += 60_000;
    delay = 0;
    fail = true;
    const second = await m.report();
    expect(second.relayer.status).toBe('down');
    expect(second.relayer.lastOkAt).toBe(okAt);
  });

  it('serves one probe per 30 s', async () => {
    let now = T0;
    const s = sources();
    const m = new ZamaHealthMonitor(s, { now: () => now });
    const [a, b] = await Promise.all([m.report(), m.report()]);
    expect(a).toBe(b);
    now += 29_999;
    await m.report();
    expect(s.head).toHaveBeenCalledTimes(1);
    now += 1;
    await m.report();
    expect(s.head).toHaveBeenCalledTimes(2);
  });

  it('leaves the operator out when the server has no key', async () => {
    const { operator: _, ...rest } = sources();
    const r = await new ZamaHealthMonitor(rest, { now: () => T0 }).report();
    expect(r.operator).toBeNull();
    expect(r.status).toBe('ok');
  });
});

describe('createZamaHealthMonitor', () => {
  it('is off unless ZAMA_ENABLED is on', () => {
    expect(createZamaHealthMonitor({})).toBeNull();
    expect(createZamaHealthMonitor({ ZAMA_ENABLED: '1' })).toBeInstanceOf(ZamaHealthMonitor);
  });
});
