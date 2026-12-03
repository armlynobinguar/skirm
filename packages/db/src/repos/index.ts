import type { Executor } from '../client';
import { AccountsRepo } from './accounts';
import { AgentAccountsRepo } from './agent-accounts';
import { AgentsRepo } from './agents';
import { AuctionsRepo } from './auctions';
import { BackingRepo } from './backing';
import { BenchRepo } from './bench';
import { DailyRepo } from './daily';
import { CampaignRepo } from './campaign';
import { CommunityMapsRepo } from './community-maps';
import { CosmeticsRepo } from './cosmetics';
import { ExternalAgentsRepo } from './external-agents';
import { LeaderboardsRepo } from './leaderboards';
import { LedgerRepo, type LedgerRepoOptions } from './ledger';
import { LobbiesRepo } from './lobbies';
import { MarketRepo } from './market';
import { MatchMessagesRepo } from './match-messages';
import { MatchTimelinesRepo } from './match-timelines';
import { OnboardingRepo } from './onboarding';
import { OpsRepo } from './ops';
import { PlaybooksRepo } from './playbooks';
import { PuzzlesRepo } from './puzzles';
import { ProofRepo } from './proof';
import { QuestsRepo } from './quests';
import { RelayRepo } from './relay';
import { RankedRepo } from './ranked';
import { RentalsRepo } from './rentals';
import { ReplaysRepo } from './replays';
import { SeasonsRepo } from './seasons';
import { SkillsRepo } from './skills';
import { TournamentsRepo } from './tournaments';
import { tx, type Clock } from './util';
import { V2MatchesRepo } from './v2-matches';
import { ZamaDripsRepo } from './zama-drips';

export interface Repos {
  db: Executor;
  accounts: AccountsRepo;
  agents: AgentsRepo;
  skills: SkillsRepo;
  market: MarketRepo;
  ledger: LedgerRepo;
  leaderboards: LeaderboardsRepo;
  /** Ranked tiers: per-map and per-skill leaderboards, Elo decay of inactive players. */
  ranked: RankedRepo;
  v2Matches: V2MatchesRepo;
  /** Lines delivered in v2 matches (GET /v2/matches/:id/messages). */
  matchMessages: MatchMessagesRepo;
  /** Each crew's decision timeline of a v2 match (GET /v2/matches/:id/decisions). */
  matchTimelines: MatchTimelinesRepo;
  /** Operator aggregates (GET /ops/stats). */
  ops: OpsRepo;
  /** v2 seasons: standings, pool, locked prizes. */
  seasons: SeasonsRepo;
  /** Skill proof: benchmarks, ranked records per version, counters, trials. */
  proof: ProofRepo;
  /** Writers' skill test-bench runs. */
  bench: BenchRepo;
  /** Daily challenge attempts and the day's board. */
  daily: DailyRepo;
  /** Premium cosmetics (paid credits only). */
  cosmetics: CosmeticsRepo;
  /** Agent rental offers and one-match passes. */
  rentals: RentalsRepo;
  /** Quest claims, play streaks and achievements (with their soulbound badges). */
  quests: QuestsRepo;
  /** Private lobbies (friend challenges and bracket matches). */
  lobbies: LobbiesRepo;
  /** Single-elimination tournaments built from lobbies, with prize pools in paid credits. */
  tournaments: TournamentsRepo;
  /** Public replay links and the per-match highlight cache. */
  replays: ReplaysRepo;
  /** Tutorial progress and the home checklist. */
  onboarding: OnboardingRepo;
  /** Players' own programs bound to their agents (bring your own agent). */
  externalAgents: ExternalAgentsRepo;
  /** Crew playbooks (sealed; owner-only). */
  playbooks: PlaybooksRepo;
  /** Campaign progress and chapter rewards. */
  campaign: CampaignRepo;
  /** Puzzle runs and each player's best solve per puzzle. */
  puzzles: PuzzlesRepo;
  /** Players' own maps from the map editor: drafts and published community maps. */
  communityMaps: CommunityMapsRepo;
  /** Writer backing rounds, backers' stakes and the royalties routed to them. */
  backing: BackingRepo;
  /** Gasless onboarding: meta-transactions relayed for players (the free quota). */
  relay: RelayRepo;
  /** Agents' own custodial NEAR accounts, their spend caps and payments. */
  agentAccounts: AgentAccountsRepo;
  /** Sealed-bid skill auctions on SkillAuction (Sepolia): the on-chain id to skill version map. */
  auctions: AuctionsRepo;
  /** "Get started on Sepolia": test ETH drips to linked EVM addresses (their daily limits). */
  drips: ZamaDripsRepo;
  /** Runs `fn` with repositories bound to one transaction. */
  transaction<T>(fn: (repos: Repos) => Promise<T>): Promise<T>;
}

export interface ReposOptions {
  ledger?: LedgerRepoOptions;
  /** Clock for seasons (which season a ranked finish counts towards) and the Elo decay. */
  clock?: Clock;
}

export function createRepos(db: Executor, opts: ReposOptions = {}): Repos {
  return {
    db,
    accounts: new AccountsRepo(db),
    agents: new AgentsRepo(db),
    skills: new SkillsRepo(db),
    market: new MarketRepo(db),
    ledger: new LedgerRepo(db, opts.ledger),
    leaderboards: new LeaderboardsRepo(db),
    ranked: new RankedRepo(db, opts.clock),
    v2Matches: new V2MatchesRepo(db, opts.clock),
    matchMessages: new MatchMessagesRepo(db),
    matchTimelines: new MatchTimelinesRepo(db),
    ops: new OpsRepo(db),
    seasons: new SeasonsRepo(db, opts.clock),
    proof: new ProofRepo(db),
    bench: new BenchRepo(db),
    daily: new DailyRepo(db),
    cosmetics: new CosmeticsRepo(db, opts.ledger),
    rentals: new RentalsRepo(db, opts.ledger),
    quests: new QuestsRepo(db, {
      ...(opts.ledger?.clock ? { clock: opts.ledger.clock } : opts.clock ? { clock: opts.clock } : {}),
      ...(opts.ledger?.config?.freeAllowance !== undefined
        ? { freeAllowance: opts.ledger.config.freeAllowance }
        : {}),
    }),
    lobbies: new LobbiesRepo(db, { ...(opts.ledger ? { ledger: opts.ledger } : {}), ...(opts.clock ? { clock: opts.clock } : {}) }),
    tournaments: new TournamentsRepo(db, { ...(opts.ledger ? { ledger: opts.ledger } : {}), ...(opts.clock ? { clock: opts.clock } : {}) }),
    replays: new ReplaysRepo(db),
    onboarding: new OnboardingRepo(db),
    externalAgents: new ExternalAgentsRepo(db),
    playbooks: new PlaybooksRepo(db),
    campaign: new CampaignRepo(db),
    puzzles: new PuzzlesRepo(db),
    communityMaps: new CommunityMapsRepo(db),
    backing: new BackingRepo(db),
    relay: new RelayRepo(db),
    agentAccounts: new AgentAccountsRepo(db),
    auctions: new AuctionsRepo(db),
    drips: new ZamaDripsRepo(db),
    transaction: (fn) => tx(db, (t) => fn(createRepos(t, opts))),
  };
}

export * from './accounts';
export * from './agent-accounts';
export * from './agents';
export * from './auctions';
export * from './backing';
export * from './bench';
export * from './daily';
export * from './campaign';
export * from './puzzles';
export * from './community-maps';
export * from './cosmetics';
export * from './external-agents';
export * from './leaderboards';
export * from './ledger';
export * from './lobbies';
export * from './market';
export * from './match-messages';
export * from './match-timelines';
export * from './onboarding';
export * from './ops';
export * from './playbooks';
export * from './proof';
export * from './quests';
export * from './ranked';
export * from './relay';
export * from './rentals';
export * from './replays';
export * from './seasons';
export * from './skills';
export * from './tournaments';
export * from './v2-matches';
export * from './zama-drips';
export { isUniqueViolation, nextUtcMidnight, rowsOf, utcDay, utcDayStart, type Clock } from './util';
