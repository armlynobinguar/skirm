import { ZAMA_HEALTH_THRESHOLDS } from '@skirm/shared';
import { describe, expect, it, vi } from 'vitest';
import { checkZamaStatus, type StatusDeps } from './status';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const RPC = 'https://rpc.example';
const API = 'https://api.example';
const KEYURL = {
  response: {
    fhe_key_info: [{ fhe_public_key: { data_id: 'pk', urls: ['https://keys.example/pk'] } }],
    crs: { '2048': { data_id: 'crs', urls: ['https://keys.example/crs'] } },
  },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A fetch routing by URL, each route answering after `ms` on a fake clock. */
function world(routes: { rpc?: () => Response; relayer?: () => Response; api?: () => Response }, ms: { rpc?: number; relayer?: number } = {}) {
  let t = 0;
  const fetch = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    const pick = u.startsWith(RPC) ? 'rpc' : u.includes('/keyurl') ? 'relayer' : 'api';
    t += pick === 'rpc' ? (ms.rpc ?? 100) : pick === 'relayer' ? (ms.relayer ?? 100) : 0;
    const route = routes[pick];
    if (!route) throw new TypeError('Failed to fetch');
    return route();
  });
  const deps: StatusDeps = { fetch: fetch as unknown as typeof globalThis.fetch, rpcUrl: RPC, apiUrl: API, now: () => NOW, clock: () => t };
  return { fetch, deps };
}

const head = (ageSec: number) => () => json({ jsonrpc: '2.0', id: 1, result: { number: '0x10', timestamp: `0x${(NOW / 1000 - ageSec).toString(16)}` } });

describe('checkZamaStatus', () => {
  it('is OK when every service answers in time', async () => {
    const { deps, fetch } = world({ rpc: head(10), relayer: () => json(KEYURL), api: () => json({ operator: null }) });
    const s = await checkZamaStatus(deps);
    expect(s.status).toBe('ok');
    expect(s.services.map((r) => [r.id, r.status])).toEqual([
      ['rpc', 'ok'],
      ['relayer', 'ok'],
      ['kms', 'ok'],
    ]);
    expect(s.services.every((r) => r.affects === '')).toBe(true);
    // The relayer is checked on the SDK's own keyurl route.
    expect(fetch).toHaveBeenCalledWith('https://relayer.testnet.zama.org/v1/keyurl', expect.anything());
  });

  it('flags a stale RPC head as slow', async () => {
    const { deps } = world({ rpc: head(ZAMA_HEALTH_THRESHOLDS.rpc.staleHeadSec + 30), relayer: () => json(KEYURL) });
    const s = await checkZamaStatus(deps);
    const rpc = s.services.find((r) => r.id === 'rpc')!;
    expect(rpc.status).toBe('slow');
    expect(rpc.detail).toMatch(/90s old/);
    expect(s.status).toBe('slow');
  });

  it('flags a slow relayer with what it affects', async () => {
    const { deps } = world({ rpc: head(5), relayer: () => json(KEYURL) }, { relayer: ZAMA_HEALTH_THRESHOLDS.relayer.slowMs + 1 });
    const s = await checkZamaStatus(deps);
    const relayer = s.services.find((r) => r.id === 'relayer')!;
    expect(relayer).toMatchObject({ status: 'slow', latencyMs: ZAMA_HEALTH_THRESHOLDS.relayer.slowMs + 1 });
    expect(relayer.affects).toBe('Encrypting bids and stakes may be slow');
  });

  it('marks the relayer and the KMS down when the relayer fails', async () => {
    const { deps } = world({ rpc: head(5), relayer: () => json({ message: 'bad gateway' }, 502) });
    const s = await checkZamaStatus(deps);
    expect(s.status).toBe('down');
    expect(s.services.find((r) => r.id === 'relayer')).toMatchObject({ status: 'down', detail: 'Answered 502' });
    expect(s.services.find((r) => r.id === 'kms')).toMatchObject({ status: 'down', detail: 'Unreachable through the relayer' });
  });

  it('adds the server operator row when the api reports one', async () => {
    const { deps } = world({
      rpc: head(5),
      relayer: () => json(KEYURL),
      api: () => json({ status: 'slow', operator: { status: 'slow', balance: 'low', backlog: 0 } }),
    });
    const s = await checkZamaStatus(deps);
    expect(s.services.find((r) => r.id === 'operator')).toMatchObject({ status: 'slow', detail: 'Gas balance is low' });
  });

  it('skips the server view when the api is off or unreachable', async () => {
    const { deps } = world({ rpc: head(5), relayer: () => json(KEYURL), api: () => json({ error: { code: 'zama_disabled' } }, 404) });
    expect((await checkZamaStatus(deps)).services.map((r) => r.id)).toEqual(['rpc', 'relayer', 'kms']);
  });
});
