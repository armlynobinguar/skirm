// Everything the api needs from the outside world, injected as one object so tests can swap the
// queue, the spend reader and the NEAR adapters (docs/backend-contract.md).
import type { Repos } from '@skirm/db';
import type { Caster } from '@skirm/decision-engine/v2';
import type { RankedDecayConfig } from '@skirm/shared';
import type { NearKeyChecker } from './near-link';
import type { ReadCache } from './read-cache';
import type { ReplayFrameReader } from './replays';
import type { RateLimitStore, RateLimits } from './rate-limit';
import type { RelayDeps } from './relay';
import type {
  AgentAccountsChain,
  AuctionReader,
  SecretMissionReader,
  BackingTxReader,
  BadgeMinter,
  BenchmarkJobData,
  ZamaHealthMonitor,
  CosmeticsChain,
  DepositVerifier,
  DripDeps,
  DropsReader,
  GasSponsor,
  ExternalTurnStore,
  SafePostOptions,
  SafePostResult,
  RentalVerifier,
  RentalsReader,
  MarketTxVerifier,
  SealedTournamentOperator,
  Minter,
  OwnershipReader,
  ServerConfig,
  Vault,
  ZamaBadgeMinter,
} from '@skirm/server';

/** Nest injection token for ApiDeps. */
export const DEPS = Symbol('skirm.api.deps');

/** The `benchmarks` queue as the api sees it: a minted version's benchmark or a buyer's trial. */
export interface BenchmarkQueue {
  enqueue(data: BenchmarkJobData): Promise<void>;
  close?(): Promise<void>;
}

/**
 * `V2_BRAIN` (not in ServerConfig) is read from the environment like the worker and realtime read
 * it: 'greedy' forces the offline brain even with a model key (LLM_API_KEY). `rankedDecay` is the worker's
 * Elo decay setting (RANKED_DECAY_DAYS / _AMOUNT, rankedDecayFromEnv), DEFAULTS.ranked.decay unset.
 */
export type ApiConfig = Pick<
  ServerConfig,
  'AUTH_MODE' | 'PRIVY_APP_ID' | 'PRIVY_VERIFICATION_KEY' | 'CREDITS_PER_NEAR'
> &
  Partial<
    Pick<
      ServerConfig,
      | 'OPS_TOKEN'
      | 'COST_ALERT_DAILY_USD'
      | 'LLM_BASE_URL'
      | 'LLM_API_KEY'
      | 'OPENROUTER_API_KEY'
      | 'LLM_MODEL'
      | 'LLM_PLANNER_MODEL'
      | 'LLM_PRICE_INPUT_USD'
      | 'LLM_PRICE_OUTPUT_USD'
      | 'llmModels'
      | 'NEAR_RENTALS_ONCHAIN'
      | 'NEAR_CONTRACT_MARKET'
    >
  > & {
    V2_BRAIN?: string | undefined;
    rankedDecay?: RankedDecayConfig;
    /** Bench runs per account per rolling hour (default DEFAULTS.bench.runsPerHour). */
    BENCH_RUNS_PER_HOUR?: number | undefined;
    /** Daily challenge attempts per account per UTC day (default DEFAULTS.daily.attemptsPerDay). */
    DAILY_ATTEMPTS?: number | undefined;
    /** Writer backing contract (env BACKING_CONTRACT). Unset: backing runs on paid credits with AUTH_MODE=dev, and is off otherwise. */
    BACKING_CONTRACT?: string | undefined;
  };

/** Model spend per UTC day as the worker and realtime sum it (Redis `cost:usd:<day>`, kept 3 days). */
export interface DailyCostReader {
  /** USD per requested day; a day with no entry is 0, and null means the store did not answer. */
  usd(days: string[]): Promise<Record<string, number> | null>;
  close?(): Promise<void>;
}

export interface ApiDeps {
  config: ApiConfig;
  repos: Repos;
  vault: Vault;
  near: {
    minter: Minter;
    deposits: DepositVerifier;
    /** Agent rental payments (`market.rent`); dev mode also takes `dev:` hashes. */
    rentals: RentalVerifier;
    /** Skill NFT purchases and listings read through RPC (outside dev hashes). */
    market: MarketTxVerifier;
    ownership: OwnershipReader;
    /** Soulbound achievement badges (`badges` contract; NoopBadges without a signer). */
    badges: BadgeMinter;
    /**
     * NEP-245 cosmetic items (`cosmetics` contract). Absent (NEAR_CONTRACT_COSMETICS unset, the
     * default): cosmetics are credits-only.
     */
    cosmetics?: CosmeticsChain;
    /** Checks NEAR link proofs outside dev mode (absent: linking is refused with 503). */
    keys?: NearKeyChecker;
    /** Reads backing-contract transactions (set with BACKING_CONTRACT). */
    backing?: BackingTxReader;
    /**
     * Agents' own custodial NEAR accounts (AGENT_ACCOUNTS_PARENT set). Absent: the feature is off,
     * GET /agents/:id/account says so and the other agent-account routes answer 503.
     */
    agentAccounts?: AgentAccountsChain;
  };
  /**
   * Gasless onboarding (POST /relay, docs/legacy-near/gasless.md): the relayer, skirm's contract ids and the
   * free quota. Absent (RELAYER_* unset): the relay routes are off and nothing else changes.
   */
  relay?: RelayDeps;
  /**
   * Sealed skill auctions on Sepolia (ZAMA_ENABLED, SkillAuction deployed): reads auctions a seller
   * registers. Absent: the /zama/auctions routes answer 404 (the EVM address link still works).
   */
  auctions?: AuctionReader;
  /**
   * "Get started on Sepolia": the test ETH drip (ZAMA_ENABLED plus ZAMA_DRIP_KEY or the operator
   * key). Absent: GET /zama/drip says it is off and POST answers 404 `drip_disabled`.
   */
  drip?: DripDeps;
  /**
   * Earned cosmetic drops on Sepolia (ZAMA_ENABLED, CosmeticDrops deployed): reads a claimed drop's
   * public rarity to grant its item. Absent: the /zama/drops routes answer 404.
   */
  drops?: DropsReader;
  /**
   * Soulbound achievement badges on Sepolia (ZAMA_ENABLED, SkirmBadges deployed, an operator key):
   * mints to the linked EVM address with the stat encrypted server-side. Absent: the NEAR badges above.
   */
  zamaBadges?: ZamaBadgeMinter;
  /**
   * Agent rentals with sealed prices on Sepolia (ZAMA_ENABLED, AgentRentals deployed): checks the
   * offers owners post and the `Rented` events that grant passes. Absent: /zama/rentals answers 404.
   */
  sealedRentals?: RentalsReader;
  /**
   * Secret missions on Sepolia (ZAMA_ENABLED, SecretMissions deployed): reads each day's public record.
   * Absent: the /zama/secret-mission routes answer 404.
   */
  secretMissions?: SecretMissionReader;
  /**
   * Sealed tournament seeding on Sepolia (ZAMA_ENABLED, SealedTournament deployed, the operator key
   * set): creates sealed tournaments on chain, draws their seed and records their results. Absent:
   * a sealed tournament is refused with 404 `sealed_disabled`.
   */
  sealedTournaments?: SealedTournamentOperator;
  /** Zama network health for GET /zama/health (ZAMA_ENABLED). Absent: the route answers 404. */
  zamaHealth?: Pick<ZamaHealthMonitor, 'report'>;
  /**
   * Gas-sponsored first transactions (EIP-7702, docs/gas-sponsorship.md): only with ZAMA_ENABLED,
   * ZAMA_SPONSOR_KEY and ZAMA_SPONSOR_DELEGATE_ADDRESS. Absent: /zama/sponsor says it is off and
   * /zama/sponsor/relay answers 404.
   */
  sponsor?: Pick<GasSponsor, 'status' | 'relay' | 'delegate'>;
  /** Benchmarks queued at mint and buyers' trials (the worker plays them). */
  benchmarkQueue: BenchmarkQueue;
  /** Daily model spend for GET /ops/stats (absent: the route reports it as unavailable). */
  costs?: DailyCostReader;
  /** Short-lived cache of hot public reads (Redis); absent, every read goes to Postgres. */
  readCache?: ReadCache;
  /** Allowed CORS origins (default http://localhost:3000). */
  corsOrigins?: string[];
  /** Request rate limits (./rate-limit.ts): Redis counters in production; absent, no limits (tests). */
  rateLimit?: { store: RateLimitStore; limits?: Partial<RateLimits>; trustedHops?: number };
  /** Bring your own agent: the pull relay shared with realtime (Redis; absent: /agent/v1/turn and /action answer 503). */
  externalTurns?: ExternalTurnStore;
  /** Tests only: the webhook transport for pings (default: the SSRF-safe safePostJson). */
  externalPost?: (url: string, body: string, opts: SafePostOptions) => Promise<SafePostResult>;
  /** Stored frames of ended matches for shared replays (absent: no playback, highlights empty). */
  replayFrames?: ReplayFrameReader;
  /** Writes the highlights' caster lines (absent: the offline template caster). */
  caster?: Caster;
  /** Tests only: the clock the daily challenge reads (default: the wall clock). */
  now?: () => Date;
}
