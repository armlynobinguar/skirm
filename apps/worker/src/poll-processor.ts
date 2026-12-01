// Sealed community votes (ZAMA_ENABLED, SealedPolls deployed, operator key): once per ISO week the
// worker opens "Skill of the week" on Sepolia with the Exchange's top skills as options, and when
// the week ends it closes last week's poll and publishes the KMS-proven totals
// (@skirm/server weeklyPollPass). Ballots and running tallies never leave the chain as plaintext;
// the worker only ever sees the final totals, the same as everyone else.
import { versionKey, type Repos } from '@skirm/db';
import { weeklyPollPass, type PollOperator, type PollPassResult } from '@skirm/server';
import { POLL_MAX_OPTIONS } from '@skirm/shared';
import { errorCode, type WorkerDeps } from './deps';

/** How often the worker checks the weekly poll (ZAMA_POLLS_INTERVAL_MS, default 5 min, at least 30 s). */
export function pollsIntervalMs(env: Record<string, string | undefined>): number {
  const n = Number(env.ZAMA_POLLS_INTERVAL_MS ?? 300_000);
  return Number.isFinite(n) && n >= 30_000 ? n : 300_000;
}

/** Descending with nulls last. */
const desc = (a: number | null, b: number | null) => (a === null || b === null ? (a === b ? 0 : a === null ? 1 : -1) : b - a);

/**
 * The poll's options: the newest public version of each skill, ranked the way the Exchange ranks
 * them by default (ranked win rate, then ranked matches), then by benchmark score; the top
 * POLL_MAX_OPTIONS names. Two skills with one name are told apart by their writer's handle.
 */
export async function topSkillLabels(repos: Pick<Repos, 'skills' | 'proof'>, max = POLL_MAX_OPTIONS): Promise<string[]> {
  const newest = new Map<string, Awaited<ReturnType<Repos['skills']['listPublic']>>[number]>();
  for (const v of await repos.skills.listPublic()) {
    const seen = newest.get(v.id);
    if (!seen || v.version > seen.version) newest.set(v.id, v);
  }
  const versions = [...newest.values()];
  const rates = await repos.proof.marketRates(versions.map((v) => ({ skillId: v.id, version: v.version })));
  const rate = (v: (typeof versions)[number]) => rates.get(versionKey(v.id, v.version));
  versions.sort(
    (a, b) =>
      desc(rate(a)?.rankedWinRate ?? null, rate(b)?.rankedWinRate ?? null) ||
      (rate(b)?.rankedMatches ?? 0) - (rate(a)?.rankedMatches ?? 0) ||
      desc(rate(a)?.benchmarkScore ?? null, rate(b)?.benchmarkScore ?? null) ||
      a.id.localeCompare(b.id),
  );
  const top = versions.slice(0, max);
  const named = new Map<string, number>();
  for (const v of top) named.set(v.name.trim().toLowerCase(), (named.get(v.name.trim().toLowerCase()) ?? 0) + 1);
  return top.map((v) => ((named.get(v.name.trim().toLowerCase()) ?? 0) > 1 ? `${v.name.trim()} · @${v.creatorHandle}` : v.name.trim()));
}

export async function processPollTick(deps: Pick<WorkerDeps, 'repos' | 'logger' | 'clock'>, operator: PollOperator): Promise<PollPassResult | null> {
  try {
    return await weeklyPollPass({
      operator,
      options: () => topSkillLabels(deps.repos),
      now: () => deps.clock.now(),
      log: deps.logger,
    });
  } catch (err) {
    deps.logger.warn('poll pass failed', { code: errorCode(err) });
    return null;
  }
}

/** Starts the weekly poll job (one pass now, then every `intervalMs`); the returned function stops it. */
export function startPollPoller(deps: Pick<WorkerDeps, 'repos' | 'logger' | 'clock'>, operator: PollOperator, intervalMs: number): () => Promise<void> {
  let busy = false;
  let running: Promise<unknown> = Promise.resolve();
  const tick = () => {
    if (busy) return;
    busy = true;
    running = processPollTick(deps, operator).finally(() => {
      busy = false;
    });
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
