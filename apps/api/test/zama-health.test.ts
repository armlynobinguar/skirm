// GET /zama/health with the monitor mocked (no RPC, no relayer).
import { ZamaHealthMonitor, type ZamaHealthSources } from '@skirm/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setup, type Harness } from './helpers';

const T0 = Date.parse('2026-12-01T12:00:00Z');
const KEYURL = {
  response: {
    fhe_key_info: [{ fhe_public_key: { data_id: 'pk', urls: ['https://keys.example/pk'] } }],
    crs: { '2048': { data_id: 'crs', urls: ['https://keys.example/crs'] } },
  },
};

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

function sources(over: Partial<ZamaHealthSources> = {}): ZamaHealthSources {
  return {
    head: vi.fn(async () => ({ number: 42, timestamp: T0 / 1000 - 6 })),
    keyurl: vi.fn(async () => KEYURL),
    operator: { balance: async () => 10n ** 18n, backlog: async () => 0 },
    ...over,
  };
}

describe('GET /zama/health', () => {
  it('answers 404 zama_disabled when Zama is off', async () => {
    h = await setup();
    const res = await h.http().get('/zama/health');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('zama_disabled');
  });

  it('reports the server view without signing in, and serves it from cache', async () => {
    const s = sources();
    h = await setup({ deps: { zamaHealth: new ZamaHealthMonitor(s, { now: () => T0 }) } });
    const res = await h.http().get('/zama/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      rpc: { status: 'ok', blockNumber: 42, headAgeSec: 6 },
      relayer: { status: 'ok' },
      kms: { status: 'ok' },
      operator: { status: 'ok', balance: 'ok', backlog: 0 },
    });
    await h.http().get('/zama/health');
    expect(s.head).toHaveBeenCalledTimes(1);
  });

  it('reports a down relayer and a low operator without leaking the account', async () => {
    const s = sources({
      keyurl: async () => {
        throw new Error('502');
      },
      operator: { balance: async () => 1n, backlog: async () => 5 },
    });
    h = await setup({ deps: { zamaHealth: new ZamaHealthMonitor(s, { now: () => T0 }) } });
    const res = await h.http().get('/zama/health');
    expect(res.body.status).toBe('down');
    expect(res.body.relayer).toEqual({ status: 'down', latencyMs: null, lastOkAt: null });
    expect(res.body.kms.status).toBe('down');
    expect(res.body.operator).toEqual({ status: 'slow', balance: 'low', backlog: 5 });
    expect(JSON.stringify(res.body)).not.toMatch(/0x[0-9a-f]{40}/i);
  });
});
