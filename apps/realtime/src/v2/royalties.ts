// Confidential skill royalties (Zama, SkillRoyalties on Sepolia): the realtime server's side. After a
// stored ranked win, in the background, every equipped skill of the winning crew that earns a royalty
// (minted, not a starter, not the winner's own: royaltyEarners) is accrued to its writer, in one
// `accrue` per match through the operator queue. Only writers who linked an EVM address
// (PUT /zama/evm-link) are paid; the address is read as the match ends. The contract draws the
// encrypted amount from the cSKIRM pool by tier (ranked, or sealed ranked when both crews sealed on
// SkirmMatch); the server never learns it. A failed send is retried; nothing here holds up a match.
import type { Repos } from '@skirm/db';
import type { RoyaltyAccrual, RoyaltyOperator } from '@skirm/server';
import { royaltyEarners, royaltyTierIndex } from '@skirm/shared';
import type { Logger } from '../deps';

/** Waits before each retry of a failed accrual. */
export const ROYALTY_RETRY_MS: readonly number[] = [5_000, 30_000];

export interface RoyaltySyncOptions {
  /** Waits before each retry (default ROYALTY_RETRY_MS). */
  retryMs?: readonly number[];
  /** Timers (the scheduler's), so tests drive the retries. */
  setTimeout: (fn: () => void, ms: number) => unknown;
}

/** A ranked win as the hub hands it over. */
export interface RoyaltyWin {
  matchId: string;
  /** The account that won (its own skills earn it nothing). */
  winnerId: string;
  /** The winning crew's skill versions that played, every agent's together. */
  skills: readonly { id: string; version: number }[];
  /** Both crews were sealed on SkirmMatch: the higher tier. */
  sealed: boolean;
}

export class SkillRoyaltySync {
  private stopped = false;

  constructor(
    private readonly operator: RoyaltyOperator,
    private readonly repos: Pick<Repos, 'accounts' | 'skills'>,
    private readonly log: Logger,
    private readonly opts: RoyaltySyncOptions,
  ) {}

  /** No more retries (shutdown). */
  stop(): void {
    this.stopped = true;
  }

  /** The accruals a win earns: one per earning skill whose writer has a linked address. */
  async accrualsFor(win: RoyaltyWin): Promise<RoyaltyAccrual[]> {
    if (!win.skills.length) return [];
    const meta = await this.repos.skills.getMany(win.skills);
    const byKey = new Map(meta.map((m) => [`${m.id}:${m.version}`, m]));
    const known = win.skills.flatMap((k) => {
      const m = byKey.get(`${k.id}:${k.version}`);
      return m ? [{ skillId: m.id, version: m.version, writerId: m.creatorId, accountBound: m.accountBound, status: m.status }] : [];
    });
    const tier = royaltyTierIndex(win.sealed);
    const addresses = new Map<string, string | null>();
    const out: RoyaltyAccrual[] = [];
    for (const s of royaltyEarners(known, win.winnerId)) {
      if (!addresses.has(s.writerId)) {
        const row = await this.repos.accounts.get(s.writerId);
        addresses.set(s.writerId, row && !row.deletedAt ? (row.evmAddress ?? null) : null);
      }
      const writer = addresses.get(s.writerId);
      if (writer) out.push({ writer, skillId: s.skillId, version: s.version, tier });
    }
    return out;
  }

  /** Accrues a ranked win's royalties (once per match); retried on failure, never throws (logged). */
  async afterWin(win: RoyaltyWin): Promise<void> {
    const waits = this.opts.retryMs ?? ROYALTY_RETRY_MS;
    for (let attempt = 0; ; attempt++) {
      try {
        const items = await this.accrualsFor(win);
        if (!items.length) return;
        if (await this.operator.accrued(win.matchId)) return;
        const txHash = await this.operator.accrue(win.matchId, items);
        this.log.info(`v2 match ${win.matchId}: ${items.length} skill royalt${items.length === 1 ? 'y' : 'ies'} accrued in ${txHash}`);
        return;
      } catch (err) {
        const last = attempt >= waits.length || this.stopped;
        this.log.warn(`v2 match ${win.matchId}: skill royalties not accrued${last ? '' : ', retrying'}: ${(err as Error).message}`);
        if (last) return;
        await new Promise<void>((resolve) => this.opts.setTimeout(resolve, waits[attempt]!));
        if (this.stopped) return;
      }
    }
  }
}
