// Sealed tournament seeding (Zama FHEVM on Sepolia): the api's operator side of packages/fhevm
// SealedTournament.sol. The api creates a sealed tournament on chain; players take their seats from
// their own wallets (paying the cSKIRM entry there) and then join off chain. Once the field is full
// the operator closes registration, which draws the seed under FHE, public-decrypts it through the
// Zama relayer and submits it with the KMS proof; the contract builds the bracket, and the api
// starts the tournament in exactly that order (`startSealed`, using the shared shuffle). Every
// bracket match decided off chain is then recorded on chain, in round order, through the operator
// queue, and the final pays the cSKIRM prizes. `syncSealedTournament` is that whole loop, idempotent:
// it compares the database with the chain and does whatever is missing, so a crash or a failed
// transaction is picked up by the next run.
//
// Gated by ZAMA_ENABLED. Env: ZAMA_OPERATOR_PRIVATE_KEY (without it nothing is sent),
// SEPOLIA_RPC_URL, ZAMA_TOURNAMENT_ADDRESS (default: the SealedTournament address in
// packages/fhevm/deployments/sepolia.json, via @skirm/fhevm/generated; not deployed yet),
// ZAMA_RELAYER_URL (default: the SDK's Sepolia relayer). The key is never logged.
import { SealedTournamentAbi, sepolia } from '@skirm/fhevm/generated';
import {
  SEALED_TOURNAMENT,
  cskirmUnits,
  retryRead,
  sealedTournamentStatus,
  waitForChain,
  waitForHandles,
  withFreshKmsProof,
  type SealedTournamentStatus,
} from '@skirm/shared';
import { Contract, JsonRpcProvider, Wallet } from 'ethers';
import { nodeRelayer, type RelayerInstance } from './benchmark-seeds';
import { OperatorQueue, operatorQueue } from './operator-queue';
import { sealedMatchKey, zamaServerConfig, type ZamaServerConfig } from './sealed-match';
import { OPERATOR_KEY_RE } from './settlement';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** The on-chain id of an off-chain tournament: keccak256 of its id's UTF-8 bytes (the web computes the same). */
export const sealedTournamentKey = (tournamentId: string): string => sealedMatchKey(tournamentId);

/** SealedTournament.getTournament, as the server uses it. */
export interface SealedTournamentState {
  status: SealedTournamentStatus;
  size: number;
  entrants: number;
  /** Entry fee in cSKIRM base units. */
  entryFee: bigint;
  regClosesAt: number;
  drawnAt: number;
  /** The verified seed (decimal) once running, else null. */
  seed: string | null;
  champion: string | null;
  runnerUp: string | null;
}

type Tx = { hash: string; wait(): Promise<unknown> };

/** The contract calls the operator needs (an ethers Contract bound to the operator wallet, or a fake). */
export interface TournamentContract {
  getTournament(key: string): Promise<{
    size: bigint;
    entrants: bigint;
    status: bigint;
    entryFee: bigint;
    regClosesAt: bigint;
    drawnAt: bigint;
    seed: bigint;
    champion: string;
    runnerUp: string;
  }>;
  entrantsOf(key: string): Promise<readonly string[]>;
  entryOf(key: string, player: string): Promise<{ registered: boolean; paid: boolean }>;
  winnerOf(key: string, round: number, slot: number): Promise<string>;
  seedHandles(key: string): Promise<readonly string[]>;
  createTournament(key: string, size: number, entryFee: bigint, regClosesAt: bigint): Promise<Tx>;
  closeRegistration(key: string): Promise<Tx>;
  finalizeSeed(key: string, clear: string, proof: string): Promise<Tx>;
  recordResult(key: string, round: number, slot: number, winner: string): Promise<Tx>;
  cancel(key: string): Promise<Tx>;
}

/** getTournament's tuple as SealedTournamentState (exported for tests). */
export function parseTournamentState(t: Awaited<ReturnType<TournamentContract['getTournament']>>): SealedTournamentState {
  const status = sealedTournamentStatus(t.status);
  const who = (a: string) => (a && a !== ZERO_ADDRESS ? a.toLowerCase() : null);
  return {
    status,
    size: Number(t.size),
    entrants: Number(t.entrants),
    entryFee: BigInt(t.entryFee),
    regClosesAt: Number(t.regClosesAt),
    drawnAt: Number(t.drawnAt),
    seed: status === 'running' || status === 'done' ? BigInt(t.seed).toString() : null,
    champion: who(t.champion),
    runnerUp: who(t.runnerUp),
  };
}

export interface SeedDraw {
  seed: string;
  /** The finalizeSeed transaction (null when someone else finalized it). */
  seedTx: string | null;
  /** Seat addresses in registration order (lower case). */
  entrants: string[];
  /** Addresses whose entry arrived in full. */
  paid: string[];
}

/** SealedTournament as the operator: ethers for transactions, the relayer for the seed's public decryption. */
export class SealedTournamentOperator {
  readonly address: string;

  constructor(
    address: string,
    private readonly contract: TournamentContract,
    private readonly relayer: () => Promise<Pick<RelayerInstance, 'publicDecrypt'>>,
    /** One operator transaction at a time (shared with the operator's other senders), so none race for a nonce. */
    private readonly queue = new OperatorQueue(),
  ) {
    this.address = address.toLowerCase();
  }

  async state(tournamentId: string): Promise<SealedTournamentState> {
    return parseTournamentState(await retryRead(() => this.contract.getTournament(sealedTournamentKey(tournamentId))));
  }

  /** Whether `player` holds a seat on chain. */
  async registered(tournamentId: string, player: string): Promise<boolean> {
    return (await retryRead(() => this.contract.entryOf(sealedTournamentKey(tournamentId), player))).registered;
  }

  /** Creates the tournament on chain; `entryFee` in whole cSKIRM, `regClosesAtMs` a Unix time in ms. */
  create(tournamentId: string, size: number, entryFee: number, regClosesAtMs: number): Promise<string> {
    return this.send(() =>
      this.contract.createTournament(sealedTournamentKey(tournamentId), size, cskirmUnits(entryFee), BigInt(Math.floor(regClosesAtMs / 1000))),
    );
  }

  /**
   * Closes a full tournament's registration (drawing the seed) if nobody did yet, public-decrypts
   * the seed and the paid mask through the relayer and submits them with the KMS proof (a rejected
   * proof is fetched again), then returns the seed, the seats and who paid. Safe to call at any
   * step: what is already done on chain is skipped.
   */
  async drawSeed(tournamentId: string): Promise<SeedDraw> {
    const key = sealedTournamentKey(tournamentId);
    let state = await this.state(tournamentId);
    if (state.status === 'open') {
      if (state.entrants < state.size) throw new Error(`sealed tournament ${tournamentId} is not full on chain (${state.entrants}/${state.size})`);
      await this.send(() => this.contract.closeRegistration(key));
      state = await waitForChain(
        () => this.state(tournamentId),
        (s) => s.status !== 'open',
        { what: 'registration to close' },
      );
    }
    let seedTx: string | null = null;
    if (state.status === 'seeding') {
      const handles = [...(await waitForHandles(() => this.contract.seedHandles(key)))];
      seedTx = await withFreshKmsProof(
        async () => (await this.relayer()).publicDecrypt(handles),
        (res) => this.send(() => this.contract.finalizeSeed(key, res.abiEncodedClearValues, res.decryptionProof)),
      );
      state = await waitForChain(
        () => this.state(tournamentId),
        (s) => s.status !== 'seeding',
        { what: 'the seed to be stored' },
      );
    }
    if (state.seed === null) throw new Error(`sealed tournament ${tournamentId} is ${state.status} on chain, not seeded`);
    const entrants = (await retryRead(() => this.contract.entrantsOf(key))).map((a) => a.toLowerCase());
    const paid: string[] = [];
    for (const a of entrants) if ((await retryRead(() => this.contract.entryOf(key, a))).paid) paid.push(a);
    return { seed: state.seed, seedTx, entrants, paid };
  }

  /** The recorded winner of (round, slot), lower case, or null. */
  async winner(tournamentId: string, round: number, slot: number): Promise<string | null> {
    const w = await retryRead(() => this.contract.winnerOf(sealedTournamentKey(tournamentId), round, slot));
    return w && w !== ZERO_ADDRESS ? w.toLowerCase() : null;
  }

  recordResult(tournamentId: string, round: number, slot: number, winner: string): Promise<string> {
    return this.send(() => this.contract.recordResult(sealedTournamentKey(tournamentId), round, slot, winner));
  }

  cancel(tournamentId: string): Promise<string> {
    return this.send(() => this.contract.cancel(sealedTournamentKey(tournamentId)));
  }

  private send(fn: () => Promise<Tx>): Promise<string> {
    return this.queue.run(async () => {
      const tx = await fn();
      await tx.wait();
      return tx.hash;
    });
  }
}

/** The slice of the tournaments repo the sync uses (TournamentsRepo in @skirm/db). */
export interface SealedTournamentStore {
  detail(id: string): Promise<
    | {
        sealed: boolean;
        size: number;
        status: string;
        entrants: number;
        entries: { account: { id: string }; evmAddress: string | null }[];
        matches: { round: number; slot: number; status: string; winnerId: string | null }[];
      }
    | undefined
  >;
  startSealed(id: string, chain: SeedDraw): Promise<unknown>;
}

export interface SyncResult {
  /** The seed was drawn and the bracket started in this run. */
  seeded: boolean;
  /** Results recorded on chain in this run, as `round:slot`. */
  recorded: string[];
  cancelled: boolean;
}

/**
 * Brings one sealed tournament's chain state in line with the database: a full field gets its seed
 * drawn and the bracket started from it; every decided bracket match the chain does not have yet is
 * recorded (round by round, so a later match's players are known on chain when it is sent); a
 * tournament cancelled off chain is cancelled on chain, so the entrants can take their refunds.
 */
export async function syncSealedTournament(op: SealedTournamentOperator, store: SealedTournamentStore, tournamentId: string): Promise<SyncResult> {
  const out: SyncResult = { seeded: false, recorded: [], cancelled: false };
  let d = await store.detail(tournamentId);
  if (!d || !d.sealed) return out;
  const chain = await op.state(tournamentId);
  if (chain.status === 'none') return out;

  if (d.status === 'cancelled') {
    if (chain.status !== 'done' && chain.status !== 'cancelled') {
      await op.cancel(tournamentId);
      out.cancelled = true;
    }
    return out;
  }

  if (d.status === 'open') {
    if (d.entrants < d.size) return out;
    await store.startSealed(tournamentId, await op.drawSeed(tournamentId));
    out.seeded = true;
    d = await store.detail(tournamentId);
    if (!d) return out;
  }

  const addressOf = new Map(d.entries.map((e) => [e.account.id, e.evmAddress]));
  const decided = d.matches
    .filter((m) => m.status === 'done' && m.winnerId)
    .sort((a, b) => a.round - b.round || a.slot - b.slot);
  for (const m of decided) {
    if (await op.winner(tournamentId, m.round, m.slot)) continue;
    const winner = addressOf.get(m.winnerId!);
    if (!winner) throw new Error(`no seat address for the winner of ${tournamentId} ${m.round}:${m.slot}`);
    await op.recordResult(tournamentId, m.round, m.slot, winner);
    out.recorded.push(`${m.round}:${m.slot}`);
  }
  return out;
}

interface SyncLog {
  warn(msg: string): void;
}

/**
 * Runs syncSealedTournament in the background, at most one run per tournament at a time, and no
 * sooner than `minGapMs` after the previous run (a page refresh does not send a transaction storm).
 * Errors are logged, never thrown: the next kick tries again.
 */
export class SealedTournamentSync {
  private readonly running = new Map<string, Promise<SyncResult | null>>();
  private readonly lastRun = new Map<string, number>();

  constructor(
    readonly operator: SealedTournamentOperator,
    private readonly store: SealedTournamentStore,
    private readonly log: SyncLog = console,
    private readonly minGapMs = 20_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Starts a run unless one is in flight or ran lately (`force` skips the gap); returns it. */
  kick(tournamentId: string, force = false): Promise<SyncResult | null> {
    const inFlight = this.running.get(tournamentId);
    if (inFlight) return inFlight;
    const last = this.lastRun.get(tournamentId) ?? -Infinity;
    if (!force && this.now() - last < this.minGapMs) return Promise.resolve(null);
    this.lastRun.set(tournamentId, this.now());
    const run = syncSealedTournament(this.operator, this.store, tournamentId)
      .catch((err: unknown) => {
        this.log.warn(`zama: sealed tournament ${tournamentId} sync failed: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      })
      .finally(() => this.running.delete(tournamentId));
    this.running.set(tournamentId, run);
    return run;
  }
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** ZAMA_TOURNAMENT_ADDRESS, else the deployments file; null when not deployed. */
export function tournamentAddress(env: Record<string, string | undefined> = process.env): string | null {
  const override = env.ZAMA_TOURNAMENT_ADDRESS?.trim();
  return override && ADDRESS_RE.test(override) ? override : sepolia.contracts.SealedTournament;
}

interface OperatorLog {
  warn(msg: string): void;
}

/**
 * The tournament operator when ZAMA_ENABLED is on, SealedTournament is deployed (or
 * ZAMA_TOURNAMENT_ADDRESS is set) and ZAMA_OPERATOR_PRIVATE_KEY holds a key; else null and sealed
 * tournaments are off (a missing or malformed key logs a warning, never the key).
 */
export function createSealedTournamentOperator(
  env: Record<string, string | undefined> = process.env,
  log: OperatorLog = console,
  cfg: ZamaServerConfig = zamaServerConfig(env),
): SealedTournamentOperator | null {
  const address = tournamentAddress(env);
  if (!cfg.enabled || !address) return null;
  const key = env.ZAMA_OPERATOR_PRIVATE_KEY?.trim();
  if (!key || !OPERATOR_KEY_RE.test(key)) {
    log.warn(
      key
        ? 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not a 32-byte hex key, sealed tournaments are off'
        : 'zama: ZAMA_OPERATOR_PRIVATE_KEY is not set, sealed tournaments are off',
    );
    return null;
  }
  const wallet = new Wallet(key.startsWith('0x') ? key : `0x${key}`, new JsonRpcProvider(cfg.rpcUrl, sepolia.chainId, { staticNetwork: true }));
  const c = new Contract(address, SealedTournamentAbi, wallet);
  const fn = (name: string) => c.getFunction(name);
  const contract: TournamentContract = {
    getTournament: (k) => fn('getTournament')(k) as ReturnType<TournamentContract['getTournament']>,
    entrantsOf: (k) => fn('entrantsOf')(k) as Promise<string[]>,
    entryOf: (k, p) => fn('entryOf')(k, p) as ReturnType<TournamentContract['entryOf']>,
    winnerOf: (k, r, s) => fn('winnerOf')(k, r, s) as Promise<string>,
    seedHandles: (k) => fn('seedHandles')(k) as Promise<string[]>,
    createTournament: (k, size, fee, closes) => fn('createTournament')(k, size, fee, closes) as Promise<Tx>,
    closeRegistration: (k) => fn('closeRegistration')(k) as Promise<Tx>,
    finalizeSeed: (k, clear, proof) => fn('finalizeSeed')(k, clear, proof) as Promise<Tx>,
    recordResult: (k, r, s, w) => fn('recordResult')(k, r, s, w) as Promise<Tx>,
    cancel: (k) => fn('cancel')(k) as Promise<Tx>,
  };
  return new SealedTournamentOperator(address, contract, nodeRelayer(cfg.rpcUrl, env.ZAMA_RELAYER_URL?.trim() || undefined), operatorQueue(wallet.address));
}

/** How long registration stays open on chain for a tournament created now. */
export const sealedRegistrationClosesAt = (nowMs: number): number => nowMs + SEALED_TOURNAMENT.registrationMs;
