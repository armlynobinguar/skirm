// api entry: env config, Postgres (migrated), vault, NEAR adapters (Noop without NEAR_OPS_*), the
// BullMQ `benchmarks` queue and the daily spend reader for /ops/stats, then HTTP on API_PORT.
import 'reflect-metadata';
import { closeDb, createDb, createRepos, migrate } from '@skirm/db';
import { rankedDecayFromEnv } from '@skirm/shared';
import {
  ConfigError,
  RedisExternalTurnStore,
  CostMonitor,
  QUEUE_BENCHMARKS,
  RedisCostStore,
  RpcBackingTxReader,
  createAuctionReader,
  createDrip,
  createDropsReader,
  createZamaBadgeMinter,
  createRentalsReader,
  createSecretMissionReader,
  createSealedTournamentOperator,
  createZamaHealthMonitor,
  createGasSponsor,
  createNearAdapters,
  createQueue,
  createRedis,
  createVault,
  installCrashReporting,
  loadConfig,
} from '@skirm/server';
import { createApp } from './app.module';
import type { ApiDeps } from './deps';
import { BullBenchmarkQueue, RedisDailyCosts, RedisSponsorCounters } from './infra';
import { RedisReadCache } from './read-cache';
import { RpcNearKeyChecker } from './near-link';
import { RedisRateLimitStore, rateLimitsFromEnv } from './rate-limit';
import { RedisReplayFrames, createApiCaster } from './replays';

async function main(): Promise<void> {
  installCrashReporting('api');
  const config = loadConfig();
  for (const w of config.warnings) console.warn(`[api] WARNING: ${w}`);

  const db = createDb(config.DATABASE_URL);
  await migrate(db);
  const repos = createRepos(db, { ledger: {} });
  const near = createNearAdapters(config);

  const queueRedis = createRedis(config.REDIS_URL);
  // The spend reader answers null when Redis is down, so its client must not queue commands forever.
  const readRedis = createRedis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
  for (const r of [queueRedis, readRedis])
    r.on('error', (err: Error) => console.error(`[api] redis: ${err.message}`));
  const benchmarkQueue = new BullBenchmarkQueue(createQueue(QUEUE_BENCHMARKS, queueRedis));
  const casterCosts = new CostMonitor({
    store: new RedisCostStore(queueRedis),
    dailyBudgetUsd: config.COST_ALERT_DAILY_USD,
    onAlert: (a) =>
      (a.level >= 1 ? console.error : console.warn)(
        `[api] cost_alert ${JSON.stringify({ day: a.day, level: a.level, spentUsd: a.spentUsd, budgetUsd: a.budgetUsd })}`,
      ),
  });

  // Writer backing on NEAR (contracts/backing) once its account is set; credits in dev otherwise.
  const backingContract = process.env.BACKING_CONTRACT?.trim() || undefined;

  const auctions = createAuctionReader(process.env);
  const drip = createDrip(process.env, { warn: (m) => console.warn(`[api] ${m}`) });
  if (drip) console.log(`[api] zama: test ETH drip on, from ${drip.sender.address} (fund this address)`);
  const drops = createDropsReader(process.env);
  // Achievement badges on Sepolia: only with ZAMA_ENABLED, SkirmBadges deployed and an operator key.
  const zamaBadges = createZamaBadgeMinter(process.env);
  const sealedRentals = createRentalsReader(process.env);
  const secretMissions = createSecretMissionReader(process.env);
  const sealedTournaments = createSealedTournamentOperator(process.env);
  const zamaHealth = createZamaHealthMonitor(process.env);
  // Off unless ZAMA_ENABLED, ZAMA_SPONSOR_KEY and ZAMA_SPONSOR_DELEGATE_ADDRESS are set.
  const sponsor = createGasSponsor(process.env, console, new RedisSponsorCounters(queueRedis));
  const deps: ApiDeps = {
    config: {
      ...config,
      V2_BRAIN: process.env.V2_BRAIN,
      BACKING_CONTRACT: backingContract,
      rankedDecay: rankedDecayFromEnv(process.env),
      ...(Number(process.env.BENCH_RUNS_PER_HOUR) > 0
        ? { BENCH_RUNS_PER_HOUR: Math.floor(Number(process.env.BENCH_RUNS_PER_HOUR)) }
        : {}),
      ...(Number(process.env.DAILY_ATTEMPTS) > 0
        ? { DAILY_ATTEMPTS: Math.floor(Number(process.env.DAILY_ATTEMPTS)) }
        : {}),
    },
    repos,
    vault: createVault(config),
    near: {
      minter: near.minter,
      deposits: near.deposits,
      rentals: near.rentals,
      market: near.market,
      ownership: near.ownership,
      badges: near.badges,
      // NEP-245 cosmetics only with NEAR_CONTRACT_COSMETICS set (off by default: credits-only).
      ...(near.cosmetics ? { cosmetics: near.cosmetics } : {}),
      keys: new RpcNearKeyChecker(near.rpc),
      ...(near.agentAccounts ? { agentAccounts: near.agentAccounts } : {}),
      ...(backingContract ? { backing: new RpcBackingTxReader(near.rpc, backingContract) } : {}),
    },
    // Gasless onboarding: only with RELAYER_ACCOUNT_ID and RELAYER_PRIVATE_KEY set (docs/legacy-near/gasless.md).
    ...(near.relayer
      ? {
          relay: {
            relayer: near.relayer,
            contracts: {
              deposits: config.NEAR_CONTRACT_DEPOSITS,
              market: config.NEAR_CONTRACT_MARKET,
              skills: config.NEAR_CONTRACT_SKILLS,
            },
            freeTxs: config.RELAYER_FREE_TXS,
          },
        }
      : {}),
    // Sealed skill auctions on Sepolia: only with ZAMA_ENABLED and SkillAuction deployed.
    ...(auctions ? { auctions } : {}),
    // "Get started on Sepolia" test ETH drip: only with ZAMA_ENABLED and a drip (or operator) key.
    ...(drip ? { drip } : {}),
    // Earned cosmetic drops on Sepolia: only with ZAMA_ENABLED and CosmeticDrops deployed.
    ...(drops ? { drops } : {}),
    // Soulbound achievement badges with an encrypted stat (SkirmBadges); else the NEAR badges above.
    ...(zamaBadges ? { zamaBadges } : {}),
    // Agent rentals with sealed prices: only with ZAMA_ENABLED and AgentRentals deployed.
    ...(sealedRentals ? { sealedRentals } : {}),
    // Secret missions on Sepolia: only with ZAMA_ENABLED and SecretMissions deployed.
    ...(secretMissions ? { secretMissions } : {}),
    // Sealed tournament seeding: only with ZAMA_ENABLED, SealedTournament deployed and the operator key.
    ...(sealedTournaments ? { sealedTournaments } : {}),
    // Zama network health (GET /zama/health): only with ZAMA_ENABLED.
    ...(zamaHealth ? { zamaHealth } : {}),
    // Gas-sponsored first transactions (EIP-7702): only once the delegate is deployed and a key is set.
    ...(sponsor ? { sponsor } : {}),
    benchmarkQueue,
    costs: new RedisDailyCosts(readRedis),
    // Hot public reads (ladders, seasons, market, tournaments, community maps) for a few seconds.
    readCache: new RedisReadCache(readRedis),
    // Bring your own agent: pull turns realtime publishes, shared through Redis.
    externalTurns: new RedisExternalTurnStore(queueRedis),
    // Shared replays read realtime's stored frames; the caster's spend joins the daily cost total.
    replayFrames: new RedisReplayFrames(readRedis),
    caster: createApiCaster({ ...config, V2_BRAIN: process.env.V2_BRAIN }, (usd) => {
      void casterCosts.record(usd).catch(() => undefined);
    }),
    rateLimit: {
      store: new RedisRateLimitStore(readRedis),
      limits: rateLimitsFromEnv(process.env, (m) => console.error(`[api] ${m}`)),
      // 1 on plain Cloud Run; 2 behind an external HTTPS load balancer.
      trustedHops: Number(process.env.TRUSTED_PROXY_HOPS ?? 1) || 1,
    },
    corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:3000')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };

  const app = await createApp(deps, { logger: ['log', 'error', 'warn'] });
  await app.listen(config.API_PORT, '0.0.0.0');
  console.log(
    `[api] listening on :${config.API_PORT} (auth ${config.AUTH_MODE}, near ${near.minter.kind}, gasless ${near.relayer ? 'on' : 'off'})`,
  );

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[api] ${signal}: shutting down`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await app.close();
      await benchmarkQueue.close();
      await Promise.all(
        [queueRedis, readRedis].map((r) => r.quit().catch(() => r.disconnect())),
      );
      await closeDb(db);
    } catch (err) {
      console.error(`[api] shutdown error: ${err instanceof Error ? err.name : 'Error'}`);
      process.exitCode = 1;
    }
    clearTimeout(force);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

// One stray rejected promise must not take the whole process (and every live match on it) down:
// log it in the same structured shape as other errors and keep serving.
process.on('unhandledRejection', (reason: unknown) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  console.error(JSON.stringify({ severity: 'ERROR', msg: 'unhandled rejection', error: err.message, stack: err.stack }));
});

main().catch((err: unknown) => {
  if (err instanceof ConfigError) console.error(`[api] ${err.message}`);
  else console.error(`[api] failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
