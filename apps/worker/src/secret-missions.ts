// Secret missions (ZAMA_ENABLED, SecretMissions deployed, operator key): a poller that keeps the
// daily mission going. Each pass opens today's mission if it is not open yet (the type follows a
// fixed rotation, @skirm/shared secretMissionKindForDay; its target N is drawn on chain with FHE
// randomness, so neither this worker nor anyone else learns it) and reveals yesterday's N and
// completion count with the KMS proof once the day is over. Both steps are idempotent on chain
// (one mission a day, one reveal), so overlapping passes and several workers are harmless: a
// duplicate send reverts and the next pass sees the done state.
//
// The operator key is shared with realtime (which submits the metrics). They run in different
// processes, so their nonces are not serialized: a rare collision fails one send, which is retried
// on the next pass (setMission / reveal here, the retry in realtime's SecretMissionSync there).
import { secretMissionDay, secretMissionKindForDay, secretMissionSpec } from '@skirm/shared';
import type { SecretMissionOperator } from '@skirm/server';
import { errorCode, type WorkerDeps } from './deps';

/** How often the worker checks (ZAMA_MISSIONS_POLL_MS, default 5 min, at least 30 s). */
export function missionPollMs(env: Record<string, string | undefined>): number {
  const n = Number(env.ZAMA_MISSIONS_POLL_MS ?? 300_000);
  return Number.isFinite(n) && n >= 30_000 ? n : 300_000;
}

export interface MissionTickResult {
  /** Today's day number. */
  day: number;
  /** The kind opened by this pass (null: it was already open, or opening failed). */
  opened: string | null;
  /** Yesterday's revealed values, when this pass revealed them. */
  revealed: { day: number; target: number; completions: number } | null;
}

/** One pass: open today's mission, reveal yesterday's. Never throws (logged). */
export async function processSecretMissionTick(
  deps: Pick<WorkerDeps, 'logger' | 'clock'>,
  op: SecretMissionOperator,
): Promise<MissionTickResult> {
  const day = secretMissionDay(deps.clock.now());
  const out: MissionTickResult = { day, opened: null, revealed: null };
  try {
    if (!(await op.mission(day)).set) {
      const kind = secretMissionKindForDay(day);
      const txHash = await op.setMission(secretMissionSpec(kind).id);
      out.opened = kind;
      deps.logger.info('secret mission opened', { day, kind, txHash });
    }
  } catch (err) {
    deps.logger.warn('secret mission not opened', { day, code: errorCode(err) });
  }
  try {
    const prev = await op.mission(day - 1);
    if (prev.set && !prev.revealed) {
      const r = await op.reveal(day - 1);
      out.revealed = { day: day - 1, ...r };
      deps.logger.info('secret mission revealed', { day: day - 1, target: r.target, completions: r.completions });
    }
  } catch (err) {
    deps.logger.warn('secret mission not revealed', { day: day - 1, code: errorCode(err) });
  }
  return out;
}

/** Starts the poller (a first pass right away); the returned function stops it and waits for a pass in flight. */
export function startSecretMissionPoller(
  deps: Pick<WorkerDeps, 'logger' | 'clock'>,
  op: SecretMissionOperator,
  intervalMs: number,
): () => Promise<void> {
  let running: Promise<unknown> = Promise.resolve();
  let busy = false;
  const pass = () => {
    if (busy) return;
    busy = true;
    running = processSecretMissionTick(deps, op).finally(() => {
      busy = false;
    });
  };
  pass();
  const timer = setInterval(pass, intervalMs);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
