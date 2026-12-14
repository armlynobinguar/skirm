import { describe, expect, it } from 'vitest';
import {
  ZAMA_HEALTH_THRESHOLDS as T,
  classifyKms,
  classifyLatency,
  classifyOperator,
  classifyRelayer,
  classifyRpc,
  relayerKeyUrl,
  worstStatus,
} from './zama-health';

const keyurl = (over: Record<string, unknown> = {}) => ({
  response: {
    fhe_key_info: [{ fhe_public_key: { data_id: 'pk', urls: ['https://keys.example/pk'] } }],
    crs: { '2048': { data_id: 'crs', urls: ['https://keys.example/crs'] } },
    ...over,
  },
});

describe('zama health thresholds', () => {
  it('rates a latency against the slow limit, no answer as down', () => {
    expect(classifyLatency(100, 1000)).toBe('ok');
    expect(classifyLatency(1000, 1000)).toBe('ok');
    expect(classifyLatency(1001, 1000)).toBe('slow');
    expect(classifyLatency(null, 1000)).toBe('down');
    expect(classifyLatency(Number.NaN, 1000)).toBe('down');
  });

  it('rates the RPC by round trip and head age', () => {
    expect(classifyRpc({ latencyMs: 200, headAgeSec: 10 })).toBe('ok');
    expect(classifyRpc({ latencyMs: T.rpc.slowMs + 1, headAgeSec: 10 })).toBe('slow');
    // A stale head is degraded even on a fast node, a dead one is down.
    expect(classifyRpc({ latencyMs: 200, headAgeSec: T.rpc.staleHeadSec })).toBe('ok');
    expect(classifyRpc({ latencyMs: 200, headAgeSec: T.rpc.staleHeadSec + 1 })).toBe('slow');
    expect(classifyRpc({ latencyMs: 200, headAgeSec: T.rpc.deadHeadSec + 1 })).toBe('down');
    expect(classifyRpc({ latencyMs: null, headAgeSec: 10 })).toBe('down');
    expect(classifyRpc({ latencyMs: 200, headAgeSec: null })).toBe('down');
  });

  it('rates the relayer by its keyurl round trip', () => {
    expect(classifyRelayer({ latencyMs: T.relayer.slowMs })).toBe('ok');
    expect(classifyRelayer({ latencyMs: T.relayer.slowMs + 1 })).toBe('slow');
    expect(classifyRelayer({ latencyMs: null })).toBe('down');
  });

  it('rates the KMS by the key material the relayer lists', () => {
    expect(classifyKms(keyurl())).toBe('ok');
    expect(classifyKms(keyurl({ fhe_key_info: [] }))).toBe('down');
    // relayer v2 shape (camelCase)
    expect(
      classifyKms({
        status: 'succeeded',
        response: { fheKeyInfo: [{ fhePublicKey: { dataId: 'pk', urls: ['https://keys.example/pk'] } }], crs: { '2048': { dataId: 'crs', urls: ['https://keys.example/crs'] } } },
      }),
    ).toBe('ok');
    expect(classifyKms(keyurl({ crs: {} }))).toBe('down');
    expect(classifyKms(keyurl({ crs: { '2048': { urls: [] } } }))).toBe('down');
    expect(classifyKms(null)).toBe('down');
    expect(classifyKms({ status: 'error' })).toBe('down');
  });

  it('rates the operator by balance and backlog, unknowns as ok', () => {
    const low = T.operator.lowBalanceWei;
    expect(classifyOperator({ balanceWei: low, backlog: 0 })).toBe('ok');
    expect(classifyOperator({ balanceWei: low - 1n, backlog: 0 })).toBe('slow');
    expect(classifyOperator({ balanceWei: low, backlog: T.operator.backlogSlow - 1 })).toBe('ok');
    expect(classifyOperator({ balanceWei: low, backlog: T.operator.backlogSlow })).toBe('slow');
    expect(classifyOperator({ balanceWei: null, backlog: null })).toBe('ok');
  });

  it('takes the worst status', () => {
    expect(worstStatus([])).toBe('ok');
    expect(worstStatus(['ok', 'slow', 'ok'])).toBe('slow');
    expect(worstStatus(['slow', 'down', 'ok'])).toBe('down');
  });

  it('builds the keyurl from a relayer URL like the SDK does', () => {
    expect(relayerKeyUrl()).toBe('https://relayer.testnet.zama.org/v2/keyurl');
    expect(relayerKeyUrl('https://relayer.testnet.zama.org/')).toBe('https://relayer.testnet.zama.org/v2/keyurl');
    expect(relayerKeyUrl('https://r.example/v2')).toBe('https://r.example/v2/keyurl');
  });
});
