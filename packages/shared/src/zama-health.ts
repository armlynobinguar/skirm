// Zama network health: the status rules the web chip and the api's GET /zama/health share.
//
// Every confidential flow leans on three outside services: the Sepolia RPC (reads and transactions),
// the Zama relayer (input proofs for encryption, the decryption gateway) and the KMS behind it (the
// keys and the threshold decryptions). When one of them is slow or down a flow fails in a confusing
// way, so the app checks them cheaply and names the one at fault. Each check is ok, slow or down;
// the thresholds below are the whole rule, and the tests pin them.

/** One service's state. `slow` means degraded: it answers, but late or with stale data. */
export type ZamaCheckStatus = 'ok' | 'slow' | 'down';

/**
 * The thresholds behind every check.
 * - rpc: a JSON-RPC round trip over slowMs is slow; no answer within timeoutMs is down. Sepolia makes
 *   a block every 12 s, so a head older than staleHeadSec (five missed blocks) means the node lags
 *   (slow), and one older than deadHeadSec means it stopped following the chain (down).
 * - relayer: GET keyurl (the SDK's first call) over slowMs is slow; no 2xx within timeoutMs is down.
 *   It is a larger JSON document than a block header, hence the looser limits.
 * - operator: the server's operator account pays gas for settlements, ladder reports and prediction
 *   reveals. Under lowBalanceWei (0.05 Sepolia ETH, roughly a few dozen settlements) is slow, and so
 *   is a backlog of backlogSlow or more of its transactions still unmined.
 */
export const ZAMA_HEALTH_THRESHOLDS = {
  rpc: { slowMs: 1_500, timeoutMs: 5_000, staleHeadSec: 60, deadHeadSec: 600 },
  relayer: { slowMs: 2_000, timeoutMs: 8_000 },
  operator: { lowBalanceWei: 50_000_000_000_000_000n, backlogSlow: 3 },
} as const;

/** The relayer SDK's Sepolia relayer (@zama-fhe/relayer-sdk SepoliaConfig.relayerUrl). */
export const ZAMA_SEPOLIA_RELAYER_URL = 'https://relayer.testnet.zama.org';

/**
 * The relayer's key-material endpoint, the cheapest one it has: the SDK fetches it first when it
 * creates an instance (GET <versioned url>/keyurl). A base URL without a version gets /v1, as the
 * SDK does for the Zama URLs; one that already ends in /v1 or /v2 is used as is.
 */
export function relayerKeyUrl(base: string = ZAMA_SEPOLIA_RELAYER_URL): string {
  const url = base.trim().replace(/\/+$/, '');
  return /\/v[12]$/.test(url) ? `${url}/keyurl` : `${url}/v2/keyurl`;
}

const RANK: Record<ZamaCheckStatus, number> = { ok: 0, slow: 1, down: 2 };

/** The worst of several statuses (ok when there are none). */
export function worstStatus(statuses: readonly ZamaCheckStatus[]): ZamaCheckStatus {
  return statuses.reduce<ZamaCheckStatus>((w, s) => (RANK[s] > RANK[w] ? s : w), 'ok');
}

/** A latency against a service's slow limit (null, no answer, is down). */
export function classifyLatency(latencyMs: number | null, slowMs: number): ZamaCheckStatus {
  if (latencyMs === null || !Number.isFinite(latencyMs)) return 'down';
  return latencyMs > slowMs ? 'slow' : 'ok';
}

/** The RPC: the round trip and how old the head block is. `latencyMs` null means no answer. */
export function classifyRpc(probe: { latencyMs: number | null; headAgeSec: number | null }): ZamaCheckStatus {
  const t = ZAMA_HEALTH_THRESHOLDS.rpc;
  const timing = classifyLatency(probe.latencyMs, t.slowMs);
  if (timing === 'down' || probe.headAgeSec === null) return 'down';
  const head: ZamaCheckStatus = probe.headAgeSec > t.deadHeadSec ? 'down' : probe.headAgeSec > t.staleHeadSec ? 'slow' : 'ok';
  return worstStatus([timing, head]);
}

/** The relayer: a 2xx keyurl answer and its round trip (`latencyMs` null: no answer or not 2xx). */
export function classifyRelayer(probe: { latencyMs: number | null }): ZamaCheckStatus {
  return classifyLatency(probe.latencyMs, ZAMA_HEALTH_THRESHOLDS.relayer.slowMs);
}

/**
 * The KMS, as far as a client can see it without decrypting anything: the keyurl answer lists the
 * FHE public key and the 2048-bit CRS the KMS generated, each with a download URL (the SDK reads
 * response.fheKeyInfo[0].fhePublicKey.urls[0] (v1: fhe_key_info/fhe_public_key) and response.crs['2048'].urls[0]). Both present
 * is ok; an answer without them (or no answer) is down, since nothing can be encrypted then. A
 * decryption is the only full test, which the flows themselves do.
 */
export function classifyKms(keyurlBody: unknown): ZamaCheckStatus {
  const r = (keyurlBody as { response?: Record<string, unknown> } | null)?.response;
  // Relayer v2 answers in camelCase (fheKeyInfo[0].fhePublicKey), v1 in snake_case.
  const keys = (r?.fheKeyInfo ?? r?.fhe_key_info) as
    | { fhePublicKey?: { urls?: unknown }; fhe_public_key?: { urls?: unknown } }[]
    | undefined;
  const pk = keys?.[0]?.fhePublicKey ?? keys?.[0]?.fhe_public_key;
  const crs = (r?.crs as Record<string, { urls?: unknown }> | undefined)?.['2048'];
  const hasUrl = (u: unknown) => Array.isArray(u) && u.length > 0 && typeof u[0] === 'string';
  return Array.isArray(keys) && hasUrl(pk?.urls) && hasUrl(crs?.urls) ? 'ok' : 'down';
}

/** The operator account: its balance (low or not) and its unmined transactions (null: unknown). */
export function classifyOperator(probe: { balanceWei: bigint | null; backlog: number | null }): ZamaCheckStatus {
  const t = ZAMA_HEALTH_THRESHOLDS.operator;
  const low = probe.balanceWei !== null && probe.balanceWei < t.lowBalanceWei;
  const queued = probe.backlog !== null && probe.backlog >= t.backlogSlow;
  return low || queued ? 'slow' : 'ok';
}

/** One check in a health report. */
export interface ZamaServiceHealth {
  status: ZamaCheckStatus;
  /** Round trip of the probe in ms (null: no answer, or not a timed check). */
  latencyMs: number | null;
}

/** GET /zama/health: the server's view, cached for 30 s. The operator key itself never appears. */
export interface ZamaServerHealth {
  /** The worst of the checks below. */
  status: ZamaCheckStatus;
  /** ISO time the checks ran (a cached answer repeats it). */
  checkedAt: string;
  rpc: ZamaServiceHealth & { blockNumber: number | null; headAgeSec: number | null };
  relayer: ZamaServiceHealth & { lastOkAt: string | null };
  kms: ZamaServiceHealth;
  /** Absent when this server has no operator key (it then only reads the chain). */
  operator: {
    status: ZamaCheckStatus;
    /** 'low' under ZAMA_HEALTH_THRESHOLDS.operator.lowBalanceWei; null when the read failed. */
    balance: 'ok' | 'low' | null;
    /** The operator's transactions sent but not mined yet (pending minus latest nonce); null unknown. */
    backlog: number | null;
  } | null;
}
