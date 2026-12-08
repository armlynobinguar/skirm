// Live Zama network health for the header chip (behind NEXT_PUBLIC_ZAMA_ENABLED).
//
// Confidential flows depend on three outside services, and when one is slow or down users see
// confusing failures. The browser checks the two it talks to directly, cheaply:
//   - the Sepolia RPC: one eth_getBlockByNumber('latest'), timed, plus how old that head block is;
//   - the Zama relayer: GET <relayer>/v1/keyurl, the SDK's own first call (no WASM is loaded for it),
//     whose answer also lists the KMS key material, which stands in for the KMS.
// The api adds what only the server sees (GET /zama/health: its operator account). The ok/slow/down
// rules and thresholds live in @skirm/shared (zama-health.ts) so both sides rate things alike.
import {
  ZAMA_HEALTH_THRESHOLDS,
  ZAMA_SEPOLIA_RELAYER_URL,
  classifyKms,
  classifyRelayer,
  classifyRpc,
  relayerKeyUrl,
  worstStatus,
  type ZamaCheckStatus,
  type ZamaServerHealth,
} from '@skirm/shared';

export type ZamaServiceId = 'rpc' | 'relayer' | 'kms' | 'operator';

/** One row of the popover. */
export interface ZamaServiceRow {
  id: ZamaServiceId;
  label: string;
  status: ZamaCheckStatus;
  /** Round trip in ms (null: no answer, or not a timed check). */
  latencyMs: number | null;
  /** What is wrong, in a few words (empty when ok). */
  detail: string;
  /** What it means for the player ("Encrypting bids may be slow"); empty when ok. */
  affects: string;
}

export interface ZamaStatusSnapshot {
  /** The worst row. */
  status: ZamaCheckStatus;
  /** Epoch ms the checks ran. */
  checkedAt: number;
  services: ZamaServiceRow[];
}

/** What each service affects, when slow and when down. */
const AFFECTS: Record<ZamaServiceId, Record<Exclude<ZamaCheckStatus, 'ok'>, string>> = {
  rpc: {
    slow: 'Balances, matches and transactions may be slow to update',
    down: 'Balances, matches and transactions cannot load',
  },
  relayer: {
    slow: 'Encrypting bids and stakes may be slow',
    down: 'Encrypting bids and stakes will fail until it is back',
  },
  kms: {
    slow: 'Revealing balances and results may be slow',
    down: 'Revealing balances and results will fail until it is back',
  },
  operator: {
    slow: 'Settling sealed matches and payouts may be delayed',
    down: 'Settling sealed matches and payouts is paused',
  },
};

function row(id: ZamaServiceId, label: string, status: ZamaCheckStatus, latencyMs: number | null, detail = ''): ZamaServiceRow {
  return { id, label, status, latencyMs, detail: status === 'ok' ? '' : detail, affects: status === 'ok' ? '' : AFFECTS[id][status] };
}

export interface StatusDeps {
  fetch: typeof fetch;
  rpcUrl: string;
  /** The api base URL (GET /zama/health); null skips the server's view. */
  apiUrl: string | null;
  relayerUrl?: string;
  /** Epoch ms. */
  now?: () => number;
  /** A monotonic ms clock for round trips. */
  clock?: () => number;
}

/** fetch with a deadline; resolves with the response and its round trip, or null. */
async function timedFetch(deps: StatusDeps, url: string, init: RequestInit, timeoutMs: number) {
  const clock = deps.clock ?? (() => performance.now());
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const start = clock();
  try {
    const res = await deps.fetch(url, { ...init, signal: ctrl.signal });
    const body: unknown = res.ok ? await res.json() : null;
    return { ok: res.ok, status: res.status, body, latencyMs: Math.max(0, Math.round(clock() - start)) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The RPC row: the latest block, timed, and its age. */
export async function probeRpc(deps: StatusDeps): Promise<ZamaServiceRow> {
  const t = ZAMA_HEALTH_THRESHOLDS.rpc;
  const res = await timedFetch(
    deps,
    deps.rpcUrl,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: ['latest', false] }),
    },
    t.timeoutMs,
  );
  const ts = (res?.body as { result?: { timestamp?: unknown } } | null)?.result?.timestamp;
  const seconds = typeof ts === 'string' ? Number.parseInt(ts, 16) : Number.NaN;
  const headAgeSec = Number.isFinite(seconds) ? Math.max(0, Math.round((deps.now ?? Date.now)() / 1000 - seconds)) : null;
  const latencyMs = res?.ok ? res.latencyMs : null;
  const status = classifyRpc({ latencyMs, headAgeSec });
  const detail = !res?.ok || headAgeSec === null ? 'No answer' : headAgeSec > t.staleHeadSec ? `Latest block is ${headAgeSec}s old` : 'Answering slowly';
  return row('rpc', 'Sepolia RPC', status, latencyMs, detail);
}

/** The relayer and KMS rows, from one keyurl call. */
export async function probeRelayer(deps: StatusDeps): Promise<[ZamaServiceRow, ZamaServiceRow]> {
  const res = await timedFetch(
    deps,
    relayerKeyUrl(deps.relayerUrl ?? ZAMA_SEPOLIA_RELAYER_URL),
    { headers: { accept: 'application/json' } },
    ZAMA_HEALTH_THRESHOLDS.relayer.timeoutMs,
  );
  const latencyMs = res?.ok ? res.latencyMs : null;
  const relayer = row(
    'relayer',
    'Zama relayer',
    classifyRelayer({ latencyMs }),
    latencyMs,
    res === null ? 'No answer' : res.ok ? 'Answering slowly' : `Answered ${res.status}`,
  );
  const kms = row(
    'kms',
    'Zama KMS',
    res?.ok ? classifyKms(res.body) : 'down',
    null,
    res?.ok ? 'No key material published' : 'Unreachable through the relayer',
  );
  return [relayer, kms];
}

/** The operator row from the server's view; null when the server has none (or did not answer). */
export async function probeServer(deps: StatusDeps): Promise<ZamaServiceRow | null> {
  if (!deps.apiUrl) return null;
  const res = await timedFetch(deps, `${deps.apiUrl}/zama/health`, { headers: { accept: 'application/json' } }, 10_000);
  const op = (res?.ok ? (res.body as ZamaServerHealth | null) : null)?.operator;
  if (!op) return null;
  const detail = [op.balance === 'low' ? 'Gas balance is low' : '', op.backlog ? `${op.backlog} transactions waiting` : '']
    .filter(Boolean)
    .join(', ');
  return row('operator', 'skirm operator', op.status, null, detail || 'Degraded');
}

/** Runs every probe side by side; a probe never throws, a failure is a down row. */
export async function checkZamaStatus(deps: StatusDeps): Promise<ZamaStatusSnapshot> {
  const [rpc, [relayer, kms], operator] = await Promise.all([probeRpc(deps), probeRelayer(deps), probeServer(deps)]);
  const services = [rpc, relayer, kms, ...(operator ? [operator] : [])];
  return { status: worstStatus(services.map((s) => s.status)), checkedAt: (deps.now ?? Date.now)(), services };
}

/** The chip's word for a status. */
export const STATUS_LABEL: Record<ZamaCheckStatus, string> = { ok: 'OK', slow: 'Slow', down: 'Down' };
