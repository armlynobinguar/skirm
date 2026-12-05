// Private lobbies and tournaments (docs/backend-contract.md, Lobbies and tournaments).
//
//   POST   /lobbies              { mapId, difficulty, talk, crewSize }  a friend lobby, host = caller
//   GET    /lobbies                                                     the caller's lobbies still to play
//   GET    /lobbies/code/:code                                          a lobby by its share code (invite preview)
//   POST   /lobbies/join         { code }                               take the guest seat
//   GET    /lobbies/:id                                                 one of the caller's lobbies
//   PATCH  /lobbies/:id          settings                               the host changes them (nobody readied)
//   DELETE /lobbies/:id                                                 a guest leaves; the host closes it
//
//   GET    /tournaments          ?status=open|running|done|cancelled    newest first (public)
//   POST   /tournaments          { name, size, mapId, difficulty, talk, crewSize, prizePool, join, sealed, entryFee }
//   GET    /tournaments/:id                                             the bracket (public)
//   POST   /tournaments/:id/join | /leave | /cancel
//   POST   /tournaments/:id/seed                                        sealed: draw the on-chain seed and start
//
// Sealed seeding (Zama, packages/fhevm SealedTournament.sol; ZAMA_ENABLED, the contract deployed and
// the operator key set): `sealed: true` creates the tournament on chain with a cSKIRM `entryFee`
// (whole cSKIRM) and no credits pool. A player registers their seat from their wallet (paying the
// entry there), then joins here with their linked EVM address; the api checks the seat on chain. When
// the field is full the api's operator draws the FHE seed, reveals it with its KMS proof and starts
// the bracket the contract built from it; results go back on chain as matches are decided (each
// GET of the tournament nudges that sync, at most every 20 s).
//
// The match itself is played over realtime (`v2_lobby_ready`, then accept and lock-in as usual). It
// is unranked: no Elo, season or registry; both crews hold credits as in a casual match. A prize
// pool is paid credits only, spent when the tournament is made and paid to the top finishers.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { RepoError, type AccountRow, type LobbyRow } from '@skirm/db';
import { SealedTournamentSync, sealedRegistrationClosesAt, sealedTournamentKey, type SealedTournamentOperator } from '@skirm/server';
import { DIFFICULTIES, MAPS_V2 } from '@skirm/engine/v2';
import { LOBBY_CODE_ALPHABET, LOBBY_CODE_LENGTH, LOBBY_TALK_RULES, SEALED_TOURNAMENT, TOURNAMENT, TOURNAMENT_SIZES } from '@skirm/shared';
import { z } from 'zod';
import { CurrentAccount, Public, mustAccount } from '../auth';
import { DEPS, type ApiDeps } from '../deps';
import { ApiError, notFound } from '../errors';
import { parse } from '../validation';
import { Invalidates } from '../cache-invalidation';
import { CACHE, readCacheOf } from '../read-cache';
import { idOr404 } from './util';

const lobbyId = z.string().regex(/^lby_[0-9A-HJKMNP-TV-Z]{26}$/);
const tournamentId = z.string().regex(/^trn_[0-9A-HJKMNP-TV-Z]{26}$/);
const code = z
  .string()
  .transform((s) => s.trim().toUpperCase())
  .pipe(z.string().length(LOBBY_CODE_LENGTH).regex(new RegExp(`^[${LOBBY_CODE_ALPHABET}]+$`)));
const mapId = z.enum(MAPS_V2.map((m) => m.id) as [string, ...string[]]);
const difficulty = z.enum(DIFFICULTIES as unknown as [string, ...string[]]);
const talk = z.enum(LOBBY_TALK_RULES);
const crewSize = z.number().int().min(1).max(3);

const settings = z.object({ mapId, difficulty: difficulty.default('normal'), talk: talk.default('any'), crewSize: crewSize.default(3) }).strict();
const settingsPatch = z.object({ mapId, difficulty, talk, crewSize }).partial().strict();
const joinBody = z.object({ code }).strict();
const tournamentBody = z
  .object({
    name: z.string().trim().min(1).max(TOURNAMENT.nameMax),
    size: z.union(TOURNAMENT_SIZES.map((n) => z.literal(n)) as unknown as [z.ZodLiteral<4>, z.ZodLiteral<8>, z.ZodLiteral<16>]),
    mapId,
    difficulty: difficulty.default('normal'),
    talk: talk.default('any'),
    crewSize: crewSize.default(3),
    prizePool: z.number().int().min(0).max(TOURNAMENT.maxPrizePool).default(0),
    join: z.boolean().default(true),
    sealed: z.boolean().default(false),
    entryFee: z.number().int().min(0).max(SEALED_TOURNAMENT.maxEntryFee).default(0),
  })
  .strict();
const listQuery = z.object({ status: z.enum(['open', 'running', 'done', 'cancelled']).optional() });

/** Lobby and tournament refusals as HTTP. */
const STATUS: Record<string, number> = {
  not_found: 404,
  forbidden: 403,
  insufficient_credits: 402,
  own_lobby: 409,
  lobby_full: 409,
  lobby_closed: 409,
  lobby_ready: 409,
  match_live: 409,
  tournament_match: 409,
  tournament_full: 409,
  not_open: 409,
  evm_link_required: 422,
  seat_taken: 409,
  sealed_seat: 409,
  sealed_prize_pool: 422,
  entry_fee_unsealed: 422,
  not_sealed: 409,
};

const sealedDisabled = () => new ApiError(404, 'sealed_disabled', 'sealed tournaments are not enabled on this server');

function refusal(err: unknown): never {
  if (err instanceof RepoError && STATUS[err.code]) {
    if (err.code === 'insufficient_credits')
      throw new ApiError(402, err.code, err.message, undefined, { need: err.details?.need, have: err.details?.have });
    throw new ApiError(STATUS[err.code]!, err.code, err.message);
  }
  throw err;
}

@Controller()
export class LobbiesController {
  private syncer: SealedTournamentSync | null = null;

  constructor(@Inject(DEPS) private readonly deps: ApiDeps) {}

  /** The sealed tournament operator, or 404 when the feature is off. */
  private operator(): SealedTournamentOperator {
    if (!this.deps.sealedTournaments) throw sealedDisabled();
    return this.deps.sealedTournaments;
  }

  /** One background sync per tournament at a time (the controller is a singleton). */
  private sync(): SealedTournamentSync {
    this.syncer ??= new SealedTournamentSync(this.operator(), this.deps.repos.tournaments);
    return this.syncer;
  }

  // ---------- Lobbies ----------

  @Post('lobbies')
  async create(@Body() body: unknown, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const s = parse(settings, body);
    const row = await this.deps.repos.lobbies.create(account.id, { ...s, crewSize: this.fitCrew(s.mapId, s.crewSize) });
    return this.deps.repos.lobbies.view(row);
  }

  @Get('lobbies')
  async mine(@CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const { lobbies } = this.deps.repos;
    return lobbies.views(await lobbies.active(account.id));
  }

  @Get('lobbies/code/:code')
  async byCode(@Param('code') raw: string, @CurrentAccount() acc?: AccountRow) {
    mustAccount(acc);
    const c = code.safeParse(raw);
    const row = c.success ? await this.deps.repos.lobbies.byCode(c.data) : undefined;
    if (!row || row.tournamentId) throw notFound('lobby');
    return this.deps.repos.lobbies.view(row);
  }

  @Post('lobbies/join')
  @HttpCode(200)
  async join(@Body() body: unknown, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const { code: c } = parse(joinBody, body);
    const row = await this.deps.repos.lobbies.join(c, account.id).catch(refusal);
    return this.deps.repos.lobbies.view(row);
  }

  @Get('lobbies/:id')
  async get(@Param('id') id: string, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const row = await this.mineOr404(idOr404(lobbyId, id, 'lobby'), account.id);
    return this.deps.repos.lobbies.view(row);
  }

  @Patch('lobbies/:id')
  async update(@Param('id') id: string, @Body() body: unknown, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const lid = idOr404(lobbyId, id, 'lobby');
    const patch = parse(settingsPatch, body);
    const current = await this.mineOr404(lid, account.id);
    const map = patch.mapId ?? current.mapId;
    const size = patch.crewSize ?? current.crewSize;
    const fitted = { ...patch, ...(patch.mapId !== undefined || patch.crewSize !== undefined ? { crewSize: this.fitCrew(map, size) } : {}) };
    const row = await this.deps.repos.lobbies.update(lid, account.id, fitted as typeof patch).catch(refusal);
    return this.deps.repos.lobbies.view(row);
  }

  @Delete('lobbies/:id')
  async leave(@Param('id') id: string, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const row = await this.deps.repos.lobbies.leave(idOr404(lobbyId, id, 'lobby'), account.id).catch(refusal);
    return this.deps.repos.lobbies.view(row);
  }

  // ---------- Tournaments ----------

  @Public()
  @Get('tournaments')
  async list(@Query() query: unknown, @CurrentAccount() account?: AccountRow) {
    const { status } = parse(listQuery, query);
    const { tournaments } = this.deps.repos;
    const [rows, joined] = await Promise.all([
      readCacheOf(this.deps).read(CACHE.tournaments.scope, `list:${status ?? '*'}`, CACHE.tournaments.ttl, () =>
        tournaments.list(status ? { status: [status] } : {}),
      ),
      account ? tournaments.joinedBy(account.id) : Promise.resolve([] as string[]),
    ]);
    const mine = new Set(joined);
    return rows.map((r) => ({ ...r, joined: mine.has(r.id) }));
  }

  @Post('tournaments')
  @Invalidates(CACHE.tournaments.scope)
  async createTournament(@Body() body: unknown, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const b = parse(tournamentBody, body);
    const op = b.sealed ? this.operator() : null;
    const row = await this.deps.repos.tournaments
      .create({ ...b, creatorId: account.id, crewSize: this.fitCrew(b.mapId, b.crewSize), talk: b.talk })
      .catch(refusal);
    if (op) {
      try {
        await op.create(row.id, row.size, row.entryFee, sealedRegistrationClosesAt(Date.now()));
      } catch {
        await this.deps.repos.tournaments.cancel(row.id, account.id).catch(() => undefined);
        throw new ApiError(503, 'chain_unavailable', 'could not create the tournament on Sepolia, try again');
      }
    }
    return this.detail(row.id, account);
  }

  @Public()
  @Get('tournaments/:id')
  async getTournament(@Param('id') id: string, @CurrentAccount() account?: AccountRow) {
    return this.detail(idOr404(tournamentId, id, 'tournament'), account);
  }

  @Post('tournaments/:id/join')
  @Invalidates(CACHE.tournaments.scope)
  @HttpCode(200)
  async joinTournament(@Param('id') id: string, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const tid = idOr404(tournamentId, id, 'tournament');
    const row = await this.deps.repos.tournaments.get(tid);
    if (!row) throw notFound('tournament');
    if (!row.sealed) {
      await this.deps.repos.tournaments.join(tid, account.id).catch(refusal);
      return this.detail(tid, account);
    }
    const op = this.operator();
    if (!account.evmAddress) throw new ApiError(422, 'evm_link_required', 'link an EVM address first');
    let seated: boolean;
    try {
      seated = await op.registered(tid, account.evmAddress);
    } catch {
      throw new ApiError(503, 'chain_unavailable', 'Sepolia RPC is unavailable, try again');
    }
    if (!seated) throw new ApiError(422, 'not_registered', 'register your seat (and pay the entry) on Sepolia first');
    const after = await this.deps.repos.tournaments.join(tid, account.id, { evmAddress: account.evmAddress }).catch(refusal);
    // The last seat: draw the seed in the background (GET shows the bracket once it is in).
    if ((await this.deps.repos.tournaments.awaitingSeed()).includes(after.id)) void this.sync().kick(tid, true);
    return this.detail(tid, account);
  }

  @Post('tournaments/:id/leave')
  @Invalidates(CACHE.tournaments.scope)
  @HttpCode(200)
  async leaveTournament(@Param('id') id: string, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const tid = idOr404(tournamentId, id, 'tournament');
    await this.deps.repos.tournaments.leave(tid, account.id).catch(refusal);
    return this.detail(tid, account);
  }

  @Post('tournaments/:id/cancel')
  @Invalidates(CACHE.tournaments.scope)
  @HttpCode(200)
  async cancelTournament(@Param('id') id: string, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const tid = idOr404(tournamentId, id, 'tournament');
    const row = await this.deps.repos.tournaments.cancel(tid, account.id).catch(refusal);
    // A sealed one is cancelled on chain too, so the entrants can take their cSKIRM back.
    if (row.sealed && this.deps.sealedTournaments) void this.sync().kick(tid, true);
    return this.detail(tid, account);
  }

  /**
   * Sealed: draws the seed on chain (closing registration), reveals it with its KMS proof and starts
   * the bracket from it, then records any decided results. Waits for it (about a minute on Sepolia);
   * a run already going is joined rather than repeated.
   */
  @Post('tournaments/:id/seed')
  @Invalidates(CACHE.tournaments.scope)
  @HttpCode(200)
  async seedTournament(@Param('id') id: string, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const tid = idOr404(tournamentId, id, 'tournament');
    const row = await this.deps.repos.tournaments.get(tid);
    if (!row) throw notFound('tournament');
    if (!row.sealed) throw new ApiError(409, 'not_sealed', 'this tournament is not seeded on chain');
    const result = await this.sync().kick(tid, true);
    if (!result) throw new ApiError(503, 'chain_unavailable', 'the seed could not be drawn on Sepolia yet, try again');
    return this.detail(tid, account);
  }

  // ---------- Helpers ----------

  /** The bracket, with the caller's entry and their lobby to play (when there is one). */
  private async detail(id: string, account?: AccountRow) {
    const d = await this.deps.repos.tournaments.detail(id);
    if (!d) throw notFound('tournament');
    const op = d.sealed ? this.deps.sealedTournaments : undefined;
    // Keeps the chain in step with the bracket (throttled; errors are logged, never shown here).
    if (op && (d.status === 'running' || (d.status === 'open' && d.entrants >= d.size))) void this.sync().kick(id);
    const chain = d.sealed ? { contract: op?.address ?? null, key: sealedTournamentKey(id) } : null;
    const you = account ? d.entries.find((e) => e.account.id === account.id) : undefined;
    const next = account
      ? d.matches.find((m) => (m.status === 'open' || m.status === 'playing') && (m.hostId === account.id || m.guestId === account.id))
      : undefined;
    return { ...d, chain, ...(account ? { you: { joined: !!you, creator: d.creator.id === account!.id, place: you?.place ?? null, prize: you?.prize ?? 0, lobbyId: next?.lobbyId ?? null } } : {}) };
  }

  /** A crew size the map takes (its start tiles cap it). */
  private fitCrew(id: string, size: number): number {
    const map = MAPS_V2.find((m) => m.id === id);
    const limit = map ? Math.min(3, map.starts.A.length, map.starts.B.length) : 3;
    return Math.min(size, limit);
  }

  private async mineOr404(id: string, accountId: string): Promise<LobbyRow> {
    const row = await this.deps.repos.lobbies.get(id);
    if (!row || (row.hostId !== accountId && row.guestId !== accountId)) throw notFound('lobby');
    return row;
  }
}
