// "Get started on Sepolia": the test ETH the api drips to a player's linked EVM address. Every drip
// is a `zama_drips` row, and the rows are the limits: one drip per account and one per address in
// any 24 hours, and at most `dailyCap` drips from the whole server in any 24 hours. reserve() takes
// a slot under a transaction-scoped advisory lock, so two requests at once (even for different
// accounts) cannot both take the last slot; the api then sends and marks the row sent or failed.
// A failed row gave nothing away and stops counting. A `pending` row keeps counting: the process
// may have died after broadcasting, so it is safer to make that player wait a day than to pay twice.
import { and, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import type { Executor } from '../client';
import { newId } from '../ids';
import { zamaDrips } from '../schema';
import { RepoError } from '../types';
import { tx } from './util';

export type ZamaDripRow = typeof zamaDrips.$inferSelect;

/** How long one drip blocks its account and its address, and the window the daily cap counts. */
export const DRIP_WINDOW_MS = 24 * 60 * 60_000;

/** Any constant key: every reserve() serialises on it (pg_advisory_xact_lock, released at commit). */
const DRIP_LOCK_KEY = 7_302_117;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export interface ReserveDripInput {
  accountId: string;
  address: string;
  amountWei: bigint;
  /** Drips the whole server may send in any 24 hours. */
  dailyCap: number;
  now?: Date;
}

/** Rows that count against a limit: sent, or still pending (may have reached the chain). */
const counting = inArray(zamaDrips.status, ['pending', 'sent']);

export class ZamaDripsRepo {
  constructor(private readonly db: Executor) {}

  /**
   * When the account (or the address, if given) may get its next drip: null when it may now, else
   * the moment its last counting drip leaves the 24-hour window.
   */
  async nextAt(accountId: string, address: string | null, now: Date = new Date(), db: Executor = this.db): Promise<Date | null> {
    const since = new Date(now.getTime() - DRIP_WINDOW_MS);
    const who = address
      ? or(eq(zamaDrips.accountId, accountId), eq(zamaDrips.address, address.toLowerCase()))
      : eq(zamaDrips.accountId, accountId);
    const [last] = await db
      .select({ createdAt: zamaDrips.createdAt })
      .from(zamaDrips)
      .where(and(who, counting, gte(zamaDrips.createdAt, since)))
      .orderBy(desc(zamaDrips.createdAt))
      .limit(1);
    return last ? new Date(last.createdAt.getTime() + DRIP_WINDOW_MS) : null;
  }

  /** Counting drips from the whole server in the last 24 hours. */
  async sentToday(now: Date = new Date(), db: Executor = this.db): Promise<number> {
    const since = new Date(now.getTime() - DRIP_WINDOW_MS);
    const [r] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(zamaDrips)
      .where(and(counting, gte(zamaDrips.createdAt, since)));
    return r?.n ?? 0;
  }

  /**
   * Takes a drip slot as a `pending` row. RepoError `drip_cooldown` (details.retryAt, ISO) when the
   * account or the address had one in the last 24 hours, `drip_daily_cap` (details.cap) when the
   * server sent its daily cap.
   */
  async reserve(input: ReserveDripInput): Promise<ZamaDripRow> {
    if (!ADDRESS_RE.test(input.address)) throw new RepoError('invalid_address', 'address must be 20 bytes of hex');
    if (input.amountWei <= 0n) throw new RangeError('drip amount must be positive');
    const now = input.now ?? new Date();
    const address = input.address.toLowerCase();
    return tx(this.db, async (t) => {
      await t.execute(sql`select pg_advisory_xact_lock(${DRIP_LOCK_KEY})`);
      const next = await this.nextAt(input.accountId, address, now, t);
      if (next && next > now)
        throw new RepoError('drip_cooldown', 'one test ETH drip per account and address a day', { retryAt: next.toISOString() });
      if ((await this.sentToday(now, t)) >= input.dailyCap)
        throw new RepoError('drip_daily_cap', 'the test ETH drip is out for today, use the public faucet', { cap: input.dailyCap });
      const [row] = await t
        .insert(zamaDrips)
        .values({
          id: newId('drp'),
          accountId: input.accountId,
          address,
          amountWei: input.amountWei.toString(),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return row!;
    });
  }

  /** The drip's transaction was broadcast. */
  async markSent(id: string, txHash: string, now = new Date()): Promise<void> {
    await this.db.update(zamaDrips).set({ status: 'sent', txHash, updatedAt: now }).where(eq(zamaDrips.id, id));
  }

  /** Nothing reached the chain: the slot is given back. */
  async markFailed(id: string, now = new Date()): Promise<void> {
    await this.db.update(zamaDrips).set({ status: 'failed', updatedAt: now }).where(eq(zamaDrips.id, id));
  }
}
