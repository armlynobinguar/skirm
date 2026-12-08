// Single-elimination tournaments of 4, 8 or 16 players, built from private lobbies. A player makes
// one (optionally funding a prize pool from their paid credits, spent at once), players join, and
// the bracket starts by itself when it is full: seeded by Elo (best first, earlier joiner on a tie),
// one lobby per first-round match. Each decided match (LobbiesRepo) moves its winner on; the next
// round's lobby is made once both of its feeders are decided. The final decides the places and pays
// the pool (tournamentPayouts) as paid credits, each prize credited once. Cancelling an open
// tournament gives the pool back to its creator. Everything runs offchain on the credits ledger.
//
// A sealed tournament (Zama, packages/fhevm SealedTournament.sol) is seeded on chain instead: each
// seat is registered from the player's wallet (the cSKIRM entry is paid there), a full field does
// not start by itself, and the api starts it with `startSealed` once the chain has drawn and
// revealed the seed, in the bracket order the contract built from it. Its prizes are paid in cSKIRM
// on chain, so it has no credits prize pool.
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  bracketRounds,
  nextMatch,
  placeOfLoser,
  seedOrder,
  sealedBracket,
  tournamentPayouts,
  type LobbyTalkRule,
  type TournamentSize,
} from '@skirm/shared';
import type { Executor } from '../client';
import { newId } from '../ids';
import { accounts, lobbies, tournamentEntries, tournaments } from '../schema';
import { RepoError } from '../types';
import { LedgerRepo, type LedgerRepoOptions } from './ledger';
import { insertLobby, type LobbyRow } from './lobby-codes';
import { concurrently, tx, type Clock } from './util';

export type TournamentRow = typeof tournaments.$inferSelect;
export type TournamentEntryRow = typeof tournamentEntries.$inferSelect;
export type TournamentStatus = 'open' | 'running' | 'done' | 'cancelled';

export interface CreateTournamentInput {
  creatorId: string;
  name: string;
  size: TournamentSize;
  mapId: string;
  difficulty: string;
  talk: LobbyTalkRule;
  crewSize: number;
  /** Paid credits the creator puts up (0: no prizes). */
  prizePool: number;
  /** The creator plays in it too (never for a sealed one: its seats are taken on chain). */
  join: boolean;
  /** Seeded on chain (SealedTournament): the api has created it there. */
  sealed?: boolean;
  /** A sealed tournament's entry fee in whole cSKIRM. */
  entryFee?: number;
}

export interface TournamentSummary {
  id: string;
  name: string;
  creator: { id: string; handle: string };
  size: number;
  entrants: number;
  mapId: string;
  difficulty: string;
  talk: LobbyTalkRule;
  crewSize: number;
  prizePool: number;
  /** Seeded on Sepolia (SealedTournament), entry and prizes in cSKIRM. */
  sealed: boolean;
  /** Entry fee in whole cSKIRM (sealed only). */
  entryFee: number;
  /** The revealed on-chain seed (decimal) and the transaction that verified it, once seeded. */
  chainSeed: string | null;
  chainSeedTx: string | null;
  status: TournamentStatus;
  champion: { id: string; handle: string } | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

export interface TournamentDetail extends TournamentSummary {
  entries: {
    account: { id: string; handle: string };
    seed: number | null;
    elo: number | null;
    place: number | null;
    prize: number;
    /** Sealed only: the seat's address, and whether its entry arrived (null until the seed is revealed). */
    evmAddress: string | null;
    paid: boolean | null;
  }[];
  /** Every bracket match made so far (round 1 first). */
  matches: {
    lobbyId: string;
    code: string;
    round: number;
    slot: number;
    hostId: string;
    guestId: string | null;
    status: string;
    matchId: string | null;
    winnerId: string | null;
  }[];
  rounds: number;
}

export interface TournamentsRepoOptions {
  ledger?: LedgerRepoOptions;
  clock?: Clock;
}

export class TournamentsRepo {
  private readonly clock: Clock;

  constructor(
    private readonly db: Executor,
    private readonly opts: TournamentsRepoOptions = {},
  ) {
    this.clock = opts.clock ?? (() => Date.now());
  }

  private now(): Date {
    return new Date(this.clock());
  }

  private ledger(t: Executor): LedgerRepo {
    return new LedgerRepo(t, this.opts.ledger);
  }

  /** Makes a tournament; a prize pool is spent from the creator's paid credits in the same transaction. */
  async create(input: CreateTournamentInput): Promise<TournamentRow> {
    const { join: wantsJoin, sealed = false, entryFee = 0, ...fields } = input;
    if (sealed && input.prizePool > 0) throw new RepoError('sealed_prize_pool', 'a sealed tournament pays its prizes in cSKIRM on chain');
    if (!sealed && entryFee > 0) throw new RepoError('entry_fee_unsealed', 'only a sealed tournament takes an entry fee');
    const join = wantsJoin && !sealed;
    return tx(this.db, async (t) => {
      const id = newId('trn');
      const now = this.now();
      const [row] = await t
        .insert(tournaments)
        .values({ id, ...fields, sealed, entryFee, createdAt: now })
        .returning();
      if (input.prizePool > 0) {
        const spent = await this.ledger(t).spend({ accountId: input.creatorId, amount: input.prizePool, ref: `tournament:${id}`, kind: 'prize_pool' });
        if (!spent.ok)
          throw new RepoError(spent.error, spent.message, spent.need !== undefined ? { need: spent.need, have: spent.have } : undefined);
      }
      if (join) await t.insert(tournamentEntries).values({ tournamentId: id, accountId: input.creatorId, joinedAt: now });
      return row!;
    });
  }

  async get(id: string): Promise<TournamentRow | undefined> {
    const [row] = await this.db.select().from(tournaments).where(eq(tournaments.id, id));
    return row;
  }

  /** Newest first; `status` narrows it. */
  async list(opts: { status?: TournamentStatus[]; limit?: number } = {}): Promise<TournamentSummary[]> {
    const rows = await this.db
      .select()
      .from(tournaments)
      .where(opts.status?.length ? inArray(tournaments.status, opts.status) : undefined)
      .orderBy(desc(tournaments.createdAt))
      .limit(opts.limit ?? 50);
    if (!rows.length) return [];
    const [counts, handles] = await concurrently(
      this.db,
      () =>
        this.db
          .select({ id: tournamentEntries.tournamentId, n: sql<number>`count(*)::int` })
          .from(tournamentEntries)
          .where(inArray(tournamentEntries.tournamentId, rows.map((r) => r.id)))
          .groupBy(tournamentEntries.tournamentId),
      () => this.handles(rows.flatMap((r) => [r.creatorId, ...(r.championId ? [r.championId] : [])])),
    );
    const n = new Map(counts.map((c) => [c.id, Number(c.n)]));
    return rows.map((r) => summary(r, n.get(r.id) ?? 0, handles));
  }

  /** Ids of the tournaments this account is entered in. */
  async joinedBy(accountId: string): Promise<string[]> {
    const rows = await this.db.select({ id: tournamentEntries.tournamentId }).from(tournamentEntries).where(eq(tournamentEntries.accountId, accountId));
    return rows.map((r) => r.id);
  }

  /** The bracket: entries (by seed, then join order) and every match made so far. */
  async detail(id: string): Promise<TournamentDetail | undefined> {
    // The row, its entries, its matches and every handle they name, in one round trip: the handles
    // are read by subquery (creator, champion and entrants of this tournament).
    const [row, entries, matches, handleRows] = await concurrently(
      this.db,
      () => this.get(id),
      () =>
        this.db
          .select()
          .from(tournamentEntries)
          .where(eq(tournamentEntries.tournamentId, id))
          .orderBy(asc(sql`coalesce(${tournamentEntries.seed}, 999)`), asc(tournamentEntries.joinedAt)),
      () =>
        this.db
          .select()
          .from(lobbies)
          .where(eq(lobbies.tournamentId, id))
          .orderBy(asc(lobbies.round), asc(lobbies.slot)),
      () =>
        this.db
          .select({ id: accounts.id, handle: accounts.handle })
          .from(accounts)
          .where(
            sql`${accounts.id} in (
              select ${tournamentEntries.accountId} from ${tournamentEntries} where ${tournamentEntries.tournamentId} = ${id}
              union select ${tournaments.creatorId} from ${tournaments} where ${tournaments.id} = ${id}
              union select ${tournaments.championId} from ${tournaments} where ${tournaments.id} = ${id}
            )`,
          ),
    );
    if (!row) return undefined;
    const handles = new Map(handleRows.map((r) => [r.id, r.handle]));
    const who = (a: string) => ({ id: a, handle: handles.get(a) ?? 'player' });
    return {
      ...summary(row, entries.length, handles),
      rounds: bracketRounds(row.size),
      entries: entries.map((e) => ({
        account: who(e.accountId),
        seed: e.seed,
        elo: e.elo,
        place: e.place,
        prize: e.prize,
        evmAddress: e.evmAddress,
        paid: e.paid,
      })),
      matches: matches.map((m) => ({
        lobbyId: m.id,
        code: m.code,
        round: m.round!,
        slot: m.slot!,
        hostId: m.hostId,
        guestId: m.guestId,
        status: m.status,
        matchId: m.matchId,
        winnerId: m.winnerId,
      })),
    };
  }

  /**
   * Enters a player; the last free place starts the bracket. Joining twice is a no-op. A sealed
   * tournament takes the address that holds the seat on chain (the caller checked it) and does not
   * start when full: `startSealed` does, once the seed is revealed.
   */
  async join(id: string, accountId: string, opts: { evmAddress?: string } = {}): Promise<TournamentRow> {
    return tx(this.db, async (t) => {
      const row = await this.locked(t, id);
      const [have] = await t
        .select()
        .from(tournamentEntries)
        .where(and(eq(tournamentEntries.tournamentId, id), eq(tournamentEntries.accountId, accountId)));
      if (have) return row;
      if (row.status !== 'open') throw new RepoError('not_open', 'this tournament is not taking players');
      const n = await this.count(t, id);
      if (n >= row.size) throw new RepoError('tournament_full', 'this tournament is full');
      const evmAddress = opts.evmAddress?.toLowerCase() ?? null;
      if (row.sealed && !evmAddress) throw new RepoError('evm_link_required', 'a sealed tournament seat needs an EVM address');
      if (row.sealed) {
        const [taken] = await t
          .select({ accountId: tournamentEntries.accountId })
          .from(tournamentEntries)
          .where(and(eq(tournamentEntries.tournamentId, id), eq(tournamentEntries.evmAddress, evmAddress!)));
        if (taken) throw new RepoError('seat_taken', 'this address already holds a seat');
      }
      await t.insert(tournamentEntries).values({ tournamentId: id, accountId, joinedAt: this.now(), evmAddress: row.sealed ? evmAddress : null });
      if (n + 1 < row.size || row.sealed) return row;
      return this.start(t, row);
    });
  }

  /** Leaves a tournament that has not started. */
  async leave(id: string, accountId: string): Promise<TournamentRow> {
    return tx(this.db, async (t) => {
      const row = await this.locked(t, id);
      if (row.status !== 'open') throw new RepoError('not_open', 'the bracket has started');
      if (row.sealed) throw new RepoError('sealed_seat', 'a seat registered on chain cannot be given back; the creator can cancel');
      await t.delete(tournamentEntries).where(and(eq(tournamentEntries.tournamentId, id), eq(tournamentEntries.accountId, accountId)));
      return row;
    });
  }

  /** The creator calls off a tournament that has not started; the prize pool goes back to them. */
  async cancel(id: string, accountId: string): Promise<TournamentRow> {
    return tx(this.db, async (t) => {
      const row = await this.locked(t, id);
      if (row.creatorId !== accountId) throw new RepoError('forbidden', 'only its creator cancels a tournament');
      if (row.status === 'cancelled') return row;
      if (row.status !== 'open') throw new RepoError('not_open', 'the bracket has started');
      const [out] = await t
        .update(tournaments)
        .set({ status: 'cancelled', endedAt: this.now() })
        .where(eq(tournaments.id, id))
        .returning();
      if (row.prizePool > 0) await this.credit(t, row.creatorId, row.prizePool, `tournament:${id}:refund`, 'prize_pool');
      return out!;
    });
  }

  /** The better-seeded player of a bracket match (the host when seeds are missing). */
  async betterSeed(lobby: LobbyRow): Promise<string> {
    if (!lobby.tournamentId || !lobby.guestId) return lobby.hostId;
    const rows = await this.db
      .select({ accountId: tournamentEntries.accountId, seed: tournamentEntries.seed })
      .from(tournamentEntries)
      .where(and(eq(tournamentEntries.tournamentId, lobby.tournamentId), inArray(tournamentEntries.accountId, [lobby.hostId, lobby.guestId])));
    const seed = (a: string) => rows.find((r) => r.accountId === a)?.seed ?? 999;
    return seed(lobby.guestId) < seed(lobby.hostId) ? lobby.guestId : lobby.hostId;
  }

  /**
   * A bracket match was decided (`lobby.winnerId`): the loser's place is written, and the winner
   * goes on. The next round's match is made once both of its feeders are decided; the final ends
   * the tournament and pays the prizes.
   */
  async decide(lobby: LobbyRow): Promise<void> {
    if (!lobby.tournamentId || lobby.round === null || lobby.slot === null || !lobby.winnerId || !lobby.guestId) return;
    // Its own transaction (a savepoint inside the caller's), so the tournament row lock below holds
    // until the bracket and prizes are written even when a caller forgets to open one.
    await tx(this.db, (t) => this.decideIn(t, lobby));
  }

  private async decideIn(t: Executor, lobby: LobbyRow): Promise<void> {
    if (!lobby.tournamentId || lobby.round === null || lobby.slot === null || !lobby.winnerId || !lobby.guestId) return;
    const row = await this.locked(t, lobby.tournamentId);
    if (row.status !== 'running') return;
    const winnerId = lobby.winnerId;
    const loserId = winnerId === lobby.hostId ? lobby.guestId : lobby.hostId;
    await this.place(t, row.id, loserId, placeOfLoser(row.size, lobby.round));
    if (lobby.round >= bracketRounds(row.size)) {
      await this.place(t, row.id, winnerId, 1);
      await t.update(tournaments).set({ status: 'done', championId: winnerId, endedAt: this.now() }).where(eq(tournaments.id, row.id));
      await this.payPrizes(t, row);
      return;
    }
    const [sibling] = await t
      .select()
      .from(lobbies)
      .where(and(eq(lobbies.tournamentId, row.id), eq(lobbies.round, lobby.round), eq(lobbies.slot, lobby.slot ^ 1)));
    if (!sibling || sibling.status !== 'done' || !sibling.winnerId) return;
    const next = nextMatch(lobby.round, lobby.slot);
    const [even, odd] = lobby.slot % 2 === 0 ? [winnerId, sibling.winnerId] : [sibling.winnerId, winnerId];
    const now = this.now();
    const made = await insertLobby(t, {
      hostId: even,
      guestId: odd,
      mapId: row.mapId,
      difficulty: row.difficulty,
      talk: row.talk,
      crewSize: row.crewSize,
      tournamentId: row.id,
      round: next.round,
      slot: next.slot,
      openedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await this.decideUnpaid(t, row, made);
  }

  /** Sealed tournaments whose field is full and still waiting for the on-chain seed. */
  async awaitingSeed(limit = 50): Promise<string[]> {
    const rows = await this.db
      .select({ id: tournaments.id })
      .from(tournaments)
      .where(
        and(
          eq(tournaments.sealed, true),
          eq(tournaments.status, 'open'),
          sql`(select count(*) from ${tournamentEntries} where ${tournamentEntries.tournamentId} = ${tournaments.id}) >= ${tournaments.size}`,
        ),
      )
      .limit(limit);
    return rows.map((r) => r.id);
  }

  /**
   * Starts a full sealed tournament from the revealed on-chain seed. `entrants` are the on-chain
   * seat addresses in registration order (SealedTournament.entrantsOf); the bracket is
   * `sealedBracket(seed, entrants)`, the order the contract built. `paid` lists the addresses whose
   * entry arrived. Bracket position p gets seed `seedOrder(size)[p]`, so the usual pairing makes
   * exactly the contract's first round. A match between a paid and an unpaid entrant is decided at
   * once for the paid one (the contract refuses the other result). Starting twice is a no-op.
   */
  async startSealed(id: string, chain: { seed: string; seedTx: string | null; entrants: readonly string[]; paid: readonly string[] }): Promise<TournamentRow> {
    return tx(this.db, async (t) => {
      const row = await this.locked(t, id);
      if (!row.sealed) throw new RepoError('not_sealed', 'this tournament is not seeded on chain');
      if (row.status !== 'open') return row;
      const field = await t
        .select({ accountId: tournamentEntries.accountId, evmAddress: tournamentEntries.evmAddress, elo: accounts.elo })
        .from(tournamentEntries)
        .innerJoin(accounts, eq(accounts.id, tournamentEntries.accountId))
        .where(eq(tournamentEntries.tournamentId, id));
      if (field.length !== row.size || chain.entrants.length !== row.size)
        throw new RepoError('not_full', 'the field is not full');
      const byAddress = new Map(field.map((e) => [e.evmAddress ?? '', e]));
      const bracket = sealedBracket(chain.seed, chain.entrants.map((a) => a.toLowerCase()));
      const paid = new Set(chain.paid.map((a) => a.toLowerCase()));
      const order = seedOrder(row.size);
      const bySeed = new Map<number, string>();
      for (const [p, address] of bracket.entries()) {
        const e = byAddress.get(address);
        if (!e) throw new RepoError('seat_mismatch', `the on-chain seat ${address} has no entry here`);
        bySeed.set(order[p]!, e.accountId);
        await t
          .update(tournamentEntries)
          .set({ seed: order[p]!, elo: e.elo, paid: paid.has(address) })
          .where(and(eq(tournamentEntries.tournamentId, id), eq(tournamentEntries.accountId, e.accountId)));
      }
      await t.update(tournaments).set({ chainSeed: chain.seed, chainSeedTx: chain.seedTx }).where(eq(tournaments.id, id));
      return this.start(t, row, bySeed);
    });
  }

  /** Seeds the full field by Elo (or by `seeded`, a sealed bracket) and makes the first round's lobbies. */
  private async start(t: Executor, row: TournamentRow, seeded?: Map<number, string>): Promise<TournamentRow> {
    const field = await t
      .select({ accountId: tournamentEntries.accountId, elo: accounts.elo, joinedAt: tournamentEntries.joinedAt })
      .from(tournamentEntries)
      .innerJoin(accounts, eq(accounts.id, tournamentEntries.accountId))
      .where(eq(tournamentEntries.tournamentId, row.id))
      .orderBy(desc(accounts.elo), asc(tournamentEntries.joinedAt), asc(tournamentEntries.accountId));
    const bySeed = seeded ?? new Map<number, string>();
    if (!seeded) {
      for (const [i, e] of field.entries()) {
        bySeed.set(i + 1, e.accountId);
        await t
          .update(tournamentEntries)
          .set({ seed: i + 1, elo: e.elo })
          .where(and(eq(tournamentEntries.tournamentId, row.id), eq(tournamentEntries.accountId, e.accountId)));
      }
    }
    const order = seedOrder(row.size);
    const now = this.now();
    const made: LobbyRow[] = [];
    for (let slot = 0; slot < row.size / 2; slot++) {
      const lobby = await insertLobby(t, {
        hostId: bySeed.get(order[slot * 2]!)!,
        guestId: bySeed.get(order[slot * 2 + 1]!)!,
        mapId: row.mapId,
        difficulty: row.difficulty,
        talk: row.talk,
        crewSize: row.crewSize,
        tournamentId: row.id,
        round: 1,
        slot,
        openedAt: now,
        createdAt: now,
        updatedAt: now,
      });
      made.push(lobby);
    }
    const [out] = await t.update(tournaments).set({ status: 'running', startedAt: now }).where(eq(tournaments.id, row.id)).returning();
    for (const lobby of made) await this.decideUnpaid(t, out!, lobby);
    return out!;
  }

  /**
   * In a sealed tournament a player whose entry never arrived cannot beat one whose entry did (the
   * contract refuses that result), so such a match is decided for the paid player as soon as it is
   * made. Two unpaid players play it out.
   */
  private async decideUnpaid(t: Executor, row: TournamentRow, lobby: LobbyRow): Promise<void> {
    if (!row.sealed || !lobby.guestId) return;
    const rows = await t
      .select({ accountId: tournamentEntries.accountId, paid: tournamentEntries.paid })
      .from(tournamentEntries)
      .where(and(eq(tournamentEntries.tournamentId, row.id), inArray(tournamentEntries.accountId, [lobby.hostId, lobby.guestId])));
    const paid = (a: string) => rows.find((r) => r.accountId === a)?.paid === true;
    if (paid(lobby.hostId) === paid(lobby.guestId)) return;
    const winnerId = paid(lobby.hostId) ? lobby.hostId : lobby.guestId;
    const [out] = await t
      .update(lobbies)
      .set({ status: 'done', winnerId, updatedAt: this.now() })
      .where(eq(lobbies.id, lobby.id))
      .returning();
    await this.decideIn(t, out!);
  }

  private async payPrizes(t: Executor, row: TournamentRow): Promise<void> {
    if (row.prizePool <= 0) return;
    const finishers = await t
      .select({ accountId: tournamentEntries.accountId, place: tournamentEntries.place })
      .from(tournamentEntries)
      .where(eq(tournamentEntries.tournamentId, row.id));
    const paid = tournamentPayouts(
      row.prizePool,
      finishers.filter((f): f is { accountId: string; place: number } => f.place !== null),
    );
    for (const p of paid) {
      await this.credit(t, p.accountId, p.credits, `tournament:${row.id}:${p.accountId}`, 'prize');
      await t
        .update(tournamentEntries)
        .set({ prize: p.credits })
        .where(and(eq(tournamentEntries.tournamentId, row.id), eq(tournamentEntries.accountId, p.accountId)));
    }
  }

  /** Paid credits in, credited once per `ref` (a repeat is skipped). */
  private async credit(t: Executor, accountId: string, credits: number, ref: string, note: 'prize' | 'prize_pool'): Promise<void> {
    const r = await this.ledger(t).topUp({ accountId, credits, receipt: ref, note });
    if (!r.ok && r.error !== 'duplicate_topup') throw new RepoError(r.error, r.message);
  }

  private async place(t: Executor, tournamentId: string, accountId: string, place: number): Promise<void> {
    await t
      .update(tournamentEntries)
      .set({ place })
      .where(and(eq(tournamentEntries.tournamentId, tournamentId), eq(tournamentEntries.accountId, accountId)));
  }

  private async count(t: Executor, id: string): Promise<number> {
    const [c] = await t
      .select({ n: sql<number>`count(*)::int` })
      .from(tournamentEntries)
      .where(eq(tournamentEntries.tournamentId, id));
    return Number(c?.n ?? 0);
  }

  private async locked(t: Executor, id: string): Promise<TournamentRow> {
    const [row] = await t.select().from(tournaments).where(eq(tournaments.id, id)).for('update');
    if (!row) throw new RepoError('not_found', 'tournament not found');
    return row;
  }

  private async handles(ids: readonly string[]): Promise<Map<string, string>> {
    const uniq = [...new Set(ids)];
    if (!uniq.length) return new Map();
    const rows = await this.db.select({ id: accounts.id, handle: accounts.handle }).from(accounts).where(inArray(accounts.id, uniq));
    return new Map(rows.map((r) => [r.id, r.handle]));
  }
}

function summary(r: TournamentRow, entrants: number, handles: Map<string, string>): TournamentSummary {
  const who = (a: string) => ({ id: a, handle: handles.get(a) ?? 'player' });
  return {
    id: r.id,
    name: r.name,
    creator: who(r.creatorId),
    size: r.size,
    entrants,
    mapId: r.mapId,
    difficulty: r.difficulty,
    talk: r.talk as LobbyTalkRule,
    crewSize: r.crewSize,
    prizePool: r.prizePool,
    sealed: r.sealed,
    entryFee: r.entryFee,
    chainSeed: r.chainSeed,
    chainSeedTx: r.chainSeedTx,
    status: r.status as TournamentStatus,
    champion: r.championId ? who(r.championId) : null,
    createdAt: r.createdAt.toISOString(),
    startedAt: r.startedAt?.toISOString() ?? null,
    endedAt: r.endedAt?.toISOString() ?? null,
  };
}
