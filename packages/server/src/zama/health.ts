// Zama network health, the server's view (GET /zama/health on the api). The web checks the RPC and
// the relayer itself; this adds what only the server can see: whether its operator account can still
// pay for settlements, ladder reports and prediction reveals, and whether its transactions are piling
// up unmined. The answer is cached for 30 s so a page full of chips costs one probe per half minute.
//
// The operator's in-process queue (operator-queue.ts) lives in the realtime process, not the api, so
// the backlog is read from the chain instead: the account's pending nonce minus its latest one, the
// transactions sent but not mined yet, whichever process sent them.
//
// Gated by ZAMA_ENABLED. Env: SEPOLIA_RPC_URL, ZAMA_RELAYER_URL (default: the SDK's Sepolia relayer),
// ZAMA_OPERATOR_PRIVATE_KEY (optional: only its address is derived, to read the balance and nonces;
// the report says ok or low, never the key, the address or the amount).
import { sepolia } from '@skirm/fhevm/generated';
import {
  ZAMA_HEALTH_THRESHOLDS,
  classifyKms,
  classifyOperator,
  classifyRelayer,
  classifyRpc,
  relayerKeyUrl,
  worstStatus,
  type ZamaServerHealth,
} from '@skirm/shared';
import { JsonRpcProvider, Wallet } from 'ethers';
import { zamaServerConfig } from './sealed-match';
import { OPERATOR_KEY_RE } from './settlement';

/** How long one report is served from cache. */
export const ZAMA_HEALTH_TTL_MS = 30_000;

/** What the monitor probes (mocked in tests). */
export interface ZamaHealthSources {
  /** The latest block's number and unix timestamp. */
  head(): Promise<{ number: number; timestamp: number }>;
  /** GET keyurl on the relayer: the parsed body on a 2xx answer, a rejection otherwise. */
  keyurl(): Promise<unknown>;
  /** The operator account, when this server has a key. */
  operator?: {
    balance(): Promise<bigint>;
    /** Transactions sent and not mined yet. */
    backlog(): Promise<number>;
  };
}

/** Resolves with the value and its round trip, or null latency on a failure or a timeout. */
async function timed<T>(fn: () => Promise<T>, timeoutMs: number, clock: () => number): Promise<{ value: T | null; latencyMs: number | null }> {
  const start = clock();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    timer.unref?.();
  });
  try {
    const out = await Promise.race([fn().then((value) => ({ value })), timeout]);
    return out ? { value: out.value, latencyMs: Math.max(0, Math.round(clock() - start)) } : { value: null, latencyMs: null };
  } catch {
    return { value: null, latencyMs: null };
  } finally {
    clearTimeout(timer);
  }
}

/** Probes the sources, at most once per ttl, and remembers the last time the relayer answered. */
export class ZamaHealthMonitor {
  private cached: { at: number; report: Promise<ZamaServerHealth> } | null = null;
  private lastRelayerOk: number | null = null;

  constructor(
    private readonly sources: ZamaHealthSources,
    private readonly opts: { ttlMs?: number; now?: () => number } = {},
  ) {}

  /** The cached report while it is fresh, else a new one (concurrent callers share it). */
  report(): Promise<ZamaServerHealth> {
    const now = this.now();
    if (this.cached && now - this.cached.at < (this.opts.ttlMs ?? ZAMA_HEALTH_TTL_MS)) return this.cached.report;
    const report = this.probe(now);
    this.cached = { at: now, report };
    return report;
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  private async probe(startedAt: number): Promise<ZamaServerHealth> {
    const t = ZAMA_HEALTH_THRESHOLDS;
    const clock = () => this.now();
    const op = this.sources.operator;
    const [head, keys, balance, backlog] = await Promise.all([
      timed(() => this.sources.head(), t.rpc.timeoutMs, clock),
      timed(() => this.sources.keyurl(), t.relayer.timeoutMs, clock),
      op ? timed(() => op.balance(), t.rpc.timeoutMs, clock) : null,
      op ? timed(() => op.backlog(), t.rpc.timeoutMs, clock) : null,
    ]);

    const headAgeSec = head.value ? Math.max(0, Math.round(startedAt / 1000 - head.value.timestamp)) : null;
    const rpc = {
      status: classifyRpc({ latencyMs: head.latencyMs, headAgeSec }),
      latencyMs: head.latencyMs,
      blockNumber: head.value?.number ?? null,
      headAgeSec,
    };
    if (keys.latencyMs !== null) this.lastRelayerOk = this.now();
    const relayer = {
      status: classifyRelayer({ latencyMs: keys.latencyMs }),
      latencyMs: keys.latencyMs,
      lastOkAt: this.lastRelayerOk === null ? null : new Date(this.lastRelayerOk).toISOString(),
    };
    const kms = { status: keys.latencyMs === null ? ('down' as const) : classifyKms(keys.value), latencyMs: null };
    const balanceWei = balance?.value ?? null;
    const operator =
      op && balance && backlog
        ? {
            status: classifyOperator({ balanceWei, backlog: backlog.value }),
            balance: balanceWei === null ? null : balanceWei < t.operator.lowBalanceWei ? ('low' as const) : ('ok' as const),
            backlog: backlog.value,
          }
        : null;
    return {
      status: worstStatus([rpc.status, relayer.status, kms.status, ...(operator ? [operator.status] : [])]),
      checkedAt: new Date(startedAt).toISOString(),
      rpc,
      relayer,
      kms,
      operator,
    };
  }
}

/** The monitor when ZAMA_ENABLED is on, else null (the route then answers 404). */
export function createZamaHealthMonitor(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): ZamaHealthMonitor | null {
  const cfg = zamaServerConfig(env);
  if (!cfg.enabled) return null;
  const provider = new JsonRpcProvider(cfg.rpcUrl, sepolia.chainId, { staticNetwork: true });
  const keyUrl = relayerKeyUrl(env.ZAMA_RELAYER_URL?.trim() || undefined);
  const key = env.ZAMA_OPERATOR_PRIVATE_KEY?.trim();
  // Only the address is kept; the Wallet (and so the key) is dropped right here.
  const address = key && OPERATOR_KEY_RE.test(key) ? new Wallet(key.startsWith('0x') ? key : `0x${key}`).address : null;
  return new ZamaHealthMonitor({
    head: async () => {
      const b = await provider.getBlock('latest');
      if (!b) throw new Error('no latest block');
      return { number: b.number, timestamp: b.timestamp };
    },
    keyurl: async () => {
      const res = await fetchImpl(keyUrl, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(ZAMA_HEALTH_THRESHOLDS.relayer.timeoutMs) });
      if (!res.ok) throw new Error(`relayer keyurl answered ${res.status}`);
      return res.json();
    },
    ...(address
      ? {
          operator: {
            balance: () => provider.getBalance(address),
            backlog: async () => {
              const [pending, latest] = await Promise.all([
                provider.getTransactionCount(address, 'pending'),
                provider.getTransactionCount(address, 'latest'),
              ]);
              return Math.max(0, pending - latest);
            },
          },
        }
      : {}),
  });
}
