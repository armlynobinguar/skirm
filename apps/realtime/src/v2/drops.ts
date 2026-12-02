// Earned cosmetic drops (Zama, CosmeticDrops on Sepolia): the realtime server's side. After a stored
// ranked win, when the winner's ranked win count reaches a milestone (every DROP_MILESTONE_WINS-th
// win) and they have linked an EVM address (PUT /zama/evm-link), the operator grants them a drop.
// The contract draws its rarity under FHE and only the player can decrypt it; the server never
// learns it. The drop id is fixed per account and milestone (dropIdFor), so a retried or repeated
// grant never gives two drops for one milestone. Off the match's hot path, and only when the
// operator is set (ZAMA_ENABLED, CosmeticDrops deployed, ZAMA_OPERATOR_PRIVATE_KEY). Drops are
// earned by playing, never bought.
import type { Repos } from '@skirm/db';
import { dropIdFor, type DropGranter } from '@skirm/server';
import { isDropMilestone } from '@skirm/shared';
import type { Logger } from '../deps';

/** Waits before each retry of a failed grant. */
export const DROP_RETRY_MS: readonly number[] = [5_000, 30_000];

export interface DropSyncOptions {
  /** Waits before each retry of a failed grant (default DROP_RETRY_MS). */
  retryMs?: readonly number[];
  /** Timers (the scheduler's). */
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}

export class CosmeticDropSync {
  /** Wakes the retries that are waiting (stop). */
  private readonly waiting = new Set<() => void>();
  private stopped = false;

  constructor(
    private readonly granter: DropGranter,
    private readonly repos: Pick<Repos, 'accounts'>,
    private readonly log: Logger,
    private readonly opts: DropSyncOptions,
  ) {}

  /** No more retries (shutdown): a grant under way finishes, a waiting one gives up. */
  stop(): void {
    this.stopped = true;
    for (const wake of [...this.waiting]) wake();
  }

  /**
   * Grants a drop when the account's ranked wins (already counting this win) hit a milestone and it
   * has a linked address. A failed grant is retried; never throws (logged).
   */
  async afterRankedWin(matchId: string, accountId: string): Promise<void> {
    const { log } = this;
    let account;
    try {
      account = await this.repos.accounts.get(accountId);
    } catch (err) {
      log.warn(`v2 match ${matchId}: cosmetic drop not checked: ${(err as Error).message}`);
      return;
    }
    if (!account?.evmAddress || !isDropMilestone(account.wins)) return;
    const wins = account.wins;
    const player = account.evmAddress;
    const dropId = dropIdFor(accountId, wins);
    const waits = this.opts.retryMs ?? DROP_RETRY_MS;
    for (let attempt = 0; ; attempt++) {
      try {
        // A grant that landed but whose receipt was lost is not sent again.
        if (await this.granter.exists(dropId)) return;
        const txHash = await this.granter.grant(dropId, player);
        log.info(`v2 match ${matchId}: cosmetic drop ${dropId} granted for ranked win ${wins} in ${txHash}`);
        return;
      } catch (err) {
        const last = attempt >= waits.length || this.stopped;
        log.warn(`v2 match ${matchId}: cosmetic drop not granted${last ? '' : ', retrying'}: ${(err as Error).message}`);
        if (last) return;
        await this.sleep(waits[attempt]!);
        if (this.stopped) return;
      }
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
