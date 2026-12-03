// Season prizes in cSKIRM on Zama (ZAMA_ENABLED, SeasonPrizes deployed, operator key set): after the
// season tick locks a season, the worker posts its final standings to SeasonPrizes, which pays each
// place its fixed split of the encrypted pool by confidential transfer. The worker never sees an
// amount; it sends the top N players' linked EVM addresses, best first (a player with no linked
// wallet is a null place, whose share the contract carries to the next season).
//
// Idempotent without a database column: the contract records whether a season is paid, and the
// worker reads that before sending. Each tick looks at the newest few locked seasons, so a payout
// that failed (RPC down, relayer slow) is sent again by a later tick, and a season is never paid
// twice (the contract would revert AlreadyPaid anyway). Without an operator this is a no-op.
import type { SeasonRow } from '@skirm/db';
import type { SeasonPrizesOperator } from '@skirm/server';
import { errorCode, type WorkerDeps } from './deps';

export type PrizeDeps = Pick<WorkerDeps, 'repos' | 'logger'> & { seasonPrizes: SeasonPrizesOperator };

/** How many of the newest locked seasons a tick checks (older ones were paid or are left alone). */
export const PRIZE_LOOKBACK = 3;

export type PrizeStatus = 'paid' | 'already_paid' | 'failed';

/** Pays every recently locked season the contract has not paid yet. Never throws. */
export async function payLockedSeasonPrizes(
  deps: PrizeDeps,
): Promise<{ number: number; status: PrizeStatus }[]> {
  const out: { number: number; status: PrizeStatus }[] = [];
  let recent: SeasonRow[];
  try {
    recent = (await deps.repos.seasons.list(PRIZE_LOOKBACK + 1)).filter((s) => s.status === 'locked');
  } catch (err) {
    deps.logger.warn('season prizes: listing seasons failed', { code: errorCode(err) });
    return out;
  }
  // Oldest first, so the carry moves forward in season order.
  for (const s of recent.slice(0, PRIZE_LOOKBACK).reverse()) out.push({ number: s.number, status: await payOne(deps, s) });
  return out;
}

async function payOne(deps: PrizeDeps, season: SeasonRow): Promise<PrizeStatus> {
  const { repos, logger, seasonPrizes: chain } = deps;
  try {
    if ((await chain.season(season.number)).paid) return 'already_paid';
    const places = await chain.places();
    const { rows } = await repos.seasons.standings(season.id, { limit: places });
    const winners: (string | null)[] = [];
    for (const r of rows) winners.push((await repos.accounts.get(r.accountId))?.evmAddress ?? null);
    const txHash = await chain.payout(season.number, winners);
    logger.info('season prizes paid', {
      seasonId: season.id,
      number: season.number,
      places: winners.length,
      linked: winners.filter(Boolean).length,
      txHash,
    });
    return 'paid';
  } catch (err) {
    logger.warn('season prizes payout failed', { seasonId: season.id, number: season.number, code: errorCode(err) });
    return 'failed';
  }
}
