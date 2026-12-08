// Secret missions (Zama, SecretMissions on Sepolia): the realtime server's side. After a stored
// ranked match, when today's mission is open, each player who queued with a linked EVM address
// (PUT /zama/evm-link) gets this match's metric submitted for them: the server computes it from the
// stored row (@skirm/shared secretMissionMetric), encrypts it with the relayer SDK as the operator
// and sends it through the operator queue; the contract checks it against the hidden N under FHE
// and keeps an encrypted "completed" flag only that player can decrypt. Every ranked match is
// submitted, losses as NOT_MET, so who was submitted says nothing about who won.
//
// Off the match's hot path: v2_end never waits for it. A failed submit is retried; a match that
// finished on the previous UTC day is not submitted (the contract only takes today's).
import type { V2MatchRow } from '@skirm/db';
import type { SecretMissionOperator } from '@skirm/server';
import { secretMissionDay, secretMissionMetric, type SecretMissionMatch } from '@skirm/shared';
import type { Team } from '@skirm/engine/v2';
import type { Logger } from '../deps';

/** Waits before each retry of a failed submission. */
export const MISSION_RETRY_MS: readonly number[] = [5_000, 30_000];

export interface MissionSyncOptions {
  /** Unix ms (the scheduler's clock). */
  now: () => number;
  /** Waits before each retry (default MISSION_RETRY_MS). */
  retryMs?: readonly number[];
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}

/** The stored row fields a mission metric is computed from. */
export type MissionRow = Pick<V2MatchRow, 'winner' | 'reason' | 'ticks' | 'scoreA' | 'scoreB' | 'debriefs' | 'endedAt'>;

/** One side's view of a stored ranked match, as the metric needs it. */
export function missionMatchOf(row: MissionRow, team: Team): SecretMissionMatch {
  const rival: Team = team === 'A' ? 'B' : 'A';
  const score = (t: Team) => (t === 'A' ? row.scoreA : row.scoreB) ?? 0;
  return {
    outcome: row.winner === 'draw' || !row.winner ? 'draw' : row.winner === team ? 'win' : 'loss',
    reason: row.reason,
    ticks: row.ticks,
    delivered: score(team),
    rivalDelivered: score(rival),
    talkSent: row.debriefs?.[team]?.talk?.sent ?? 0,
  };
}

export class SecretMissionSync {
  private readonly waiting = new Set<() => void>();
  private stopped = false;

  constructor(
    private readonly operator: SecretMissionOperator,
    private readonly log: Logger,
    private readonly opts: MissionSyncOptions,
  ) {}

  /** No more retries (shutdown): a submission under way finishes, a waiting one gives up. */
  stop(): void {
    this.stopped = true;
    for (const wake of [...this.waiting]) wake();
  }

  /**
   * Submits each linked player's metric for a stored ranked match, if the match's UTC day has a mission
   * and that day is still today. Never throws (logged).
   */
  async afterMatch(matchId: string, row: MissionRow, addresses: Partial<Record<Team, string | undefined>>): Promise<void> {
    const day = secretMissionDay(row.endedAt?.getTime() ?? this.opts.now());
    const players = (['A', 'B'] as const).filter((t) => !!addresses[t]);
    if (!players.length || addresses.A === addresses.B) return;
    const waits = this.opts.retryMs ?? MISSION_RETRY_MS;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.submitAll(matchId, row, day, players, addresses);
        return;
      } catch (err) {
        const last = attempt >= waits.length || this.stopped || secretMissionDay(this.opts.now()) !== day;
        this.log.warn(`v2 match ${matchId}: secret mission not submitted${last ? '' : ', retrying'}: ${(err as Error).message}`);
        if (last) return;
        await this.sleep(waits[attempt]!);
        if (this.stopped) return;
      }
    }
  }

  private async submitAll(matchId: string, row: MissionRow, day: number, players: readonly Team[], addresses: Partial<Record<Team, string | undefined>>): Promise<void> {
    if (secretMissionDay(this.opts.now()) !== day) return;
    const mission = await this.operator.mission(day);
    if (!mission.set) return;
    for (const t of players) {
      const address = addresses[t]!;
      if (await this.operator.submitted(day, matchId, address)) continue;
      const metric = secretMissionMetric(mission.kind, missionMatchOf(row, t));
      const txHash = await this.operator.submit(day, matchId, address, metric);
      this.log.info(`v2 match ${matchId}: secret mission submitted for team ${t} in ${txHash}`);
    }
  }

  private sleep(ms: number): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        this.waiting.delete(done);
        this.opts.clearTimeout(timer);
        resolve();
      };
      const timer = this.opts.setTimeout(done, ms);
      this.waiting.add(done);
    });
  }
}
