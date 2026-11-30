// Env config for api, worker and realtime, parsed with zod (docs/backend-contract.md, Environment).
import { DbConfigError, resolveDbConnection } from '@skirm/db';
import { DEFAULTS, ModelCatalogError, parseModelCatalog, type ModelChoice } from '@skirm/shared';
import { z } from 'zod';

/** Local stand-in for Cloud KMS `skill-prompt-kek`: 32 bytes, base64. Never use outside dev. */
export const DEV_SKILL_KEK = Buffer.from('skirm-dev-kek-not-for-production').toString('base64');

export const ENV_DEFAULTS = {
  DATABASE_URL: 'postgres://skirm:skirm@localhost:5432/skirm',
  REDIS_URL: 'redis://localhost:6379',
  AUTH_MODE: 'dev',
  SKILL_KEK: DEV_SKILL_KEK,
  NEAR_NETWORK: 'testnet',
  NEAR_RPC_URL: 'https://test.rpc.fastnear.com',
  NEAR_RPC_FALLBACK_URL: 'https://near-testnet.drpc.org',
  NEAR_CONTRACT_SKILLS: 'skills.playskirm.testnet',
  NEAR_CONTRACT_MARKET: 'market.playskirm.testnet',
  NEAR_CONTRACT_REGISTRY: 'registry.playskirm.testnet',
  NEAR_CONTRACT_DEPOSITS: 'deposits.playskirm.testnet',
  NEAR_CONTRACT_SEASONS: 'seasons.playskirm.testnet',
  NEAR_CONTRACT_BADGES: 'badges.playskirm.testnet',
  /** One credit is priced off DEFAULTS.credits (priceUsd at an assumed $1 NEAR). */
  CREDITS_PER_NEAR: DEFAULTS.credits.perNear,
  COST_ALERT_DAILY_USD: 10,
  /** The model provider: any OpenAI-compatible API (same defaults as @skirm/decision-engine's DEFAULT_LLM_*). */
  LLM_BASE_URL: 'https://openrouter.ai/api/v1',
  LLM_MODEL: 'anthropic/claude-haiku-5.5',
  RELAYER_FREE_TXS: 3,
  API_PORT: 4000,
  REALTIME_PORT: 4001,
  PUBLIC_API_URL: 'http://localhost:4000',
  PUBLIC_WS_URL: 'ws://localhost:4001/ws',
} as const;

/** Empty strings in .env files mean "unset". */
const optional = () =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? undefined : v));
const withDefault = (d: string) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? d : v.trim()));
const enumWithDefault = <const T extends readonly [string, ...string[]]>(values: T, d: T[number]) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.enum(values).default(d as never),
  );
const port = (d: number) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === '') return d;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        ctx.addIssue({ code: 'custom', message: 'must be a port number' });
        return z.NEVER;
      }
      return n;
    });
/** USD per million tokens, ≥ 0; unset stays undefined. */
const usdPerMTok = () =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === '') return undefined;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) {
        ctx.addIssue({ code: 'custom', message: 'must be a number of USD per million tokens ≥ 0' });
        return z.NEVER;
      }
      return n;
    });
const nearAccount = (d: string) =>
  withDefault(d).refine((v) => /^(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/.test(v), {
    message: 'must be a NEAR account id',
  });
const url = (d: string, protocols: string[]) =>
  withDefault(d).refine(
    (v) => {
      try {
        return protocols.includes(new URL(v).protocol);
      } catch {
        return false;
      }
    },
    { message: `must be a ${protocols.join(' or ')} URL` },
  );

export const envSchema = z
  .object({
    NODE_ENV: withDefault('development'),
    DATABASE_URL: url(ENV_DEFAULTS.DATABASE_URL, ['postgres:', 'postgresql:']),
    /**
     * Postgres TLS (@skirm/db resolveDbConnection): unset follows DATABASE_URL's `sslmode` (no TLS
     * without one, as for the local Docker Postgres); true/require, verify-ca, verify-full or false.
     */
    DATABASE_SSL: optional(),
    /** PEM CA for verify-ca / verify-full (and a chain check under require). */
    DATABASE_SSL_CA: optional(),
    /** Postgres pool size per process (2-100; default 5). Sum over every process stays under the pooler's limit. */
    DATABASE_POOL_MAX: optional(),
    REDIS_URL: url(ENV_DEFAULTS.REDIS_URL, ['redis:', 'rediss:']),
    AUTH_MODE: enumWithDefault(['dev', 'privy'] as const, 'dev'),
    /**
     * `true` lets NODE_ENV=production run dev settings (AUTH_MODE=dev, the built-in dev SKILL_KEK):
     * the local docker stack only. Unset, a production server refuses them: dev auth trusts the
     * x-dev-user header (anyone signs in as anyone) and accepts `dev:` payment hashes.
     */
    ALLOW_DEV_IN_PRODUCTION: z.enum(['true', 'false']).optional(),
    PRIVY_APP_ID: optional(),
    PRIVY_VERIFICATION_KEY: optional(),
    /**
     * The model brain's provider (docs/backend-contract.md, Environment): any OpenAI-compatible
     * chat-completions API. LLM_API_KEY unset → OPENROUTER_API_KEY (its old name); neither set →
     * the offline greedy brain (unless V2_BRAIN=model with a keyless local LLM_BASE_URL).
     */
    LLM_BASE_URL: url(ENV_DEFAULTS.LLM_BASE_URL, ['https:', 'http:']),
    LLM_API_KEY: optional(),
    OPENROUTER_API_KEY: optional(),
    LLM_MODEL: withDefault(ENV_DEFAULTS.LLM_MODEL),
    /** Unset → LLM_MODEL. */
    LLM_PLANNER_MODEL: optional(),
    /**
     * Models players may pick per agent outside ranked, as JSON [{id, label?, rateMultiplierBps}]
     * (@skirm/shared parseModelCatalog). Unset → LLM_MODEL alone at 1.0x.
     */
    LLM_MODELS: optional(),
    /** Cost estimate when the provider returns no cost (OpenRouter returns one). */
    LLM_PRICE_INPUT_USD: usdPerMTok(),
    LLM_PRICE_OUTPUT_USD: usdPerMTok(),
    /** Unset → SKILL_KEK_KMS if set, else the built-in dev key. */
    SKILL_KEK: optional().refine((v) => v === undefined || decodeKek(v.trim()) !== undefined, {
      message: 'must be base64 of exactly 32 bytes',
    }),
    /** Cloud KMS key that wraps data keys when SKILL_KEK is unset. */
    SKILL_KEK_KMS: optional().refine(
      (v) =>
        v === undefined ||
        /^projects\/[a-z0-9.:-]+\/locations\/[a-z0-9-]+\/keyRings\/[A-Za-z0-9_-]+\/cryptoKeys\/[A-Za-z0-9_-]+$/.test(
          v.trim(),
        ),
      { message: 'must be projects/<p>/locations/<l>/keyRings/<r>/cryptoKeys/<k>' },
    ),
    /**
     * NEAR_ENABLED=1|true turns the legacy NEAR integration back on (ops signer, relayer, agent
     * accounts, cosmetics). Off by default: skirm runs on Zama (Sepolia) and every NEAR adapter is Noop.
     */
    NEAR_ENABLED: optional(),
    NEAR_NETWORK: enumWithDefault(['testnet', 'mainnet'] as const, 'testnet'),
    NEAR_RPC_URL: url(ENV_DEFAULTS.NEAR_RPC_URL, ['https:', 'http:']),
    NEAR_RPC_FALLBACK_URL: url(ENV_DEFAULTS.NEAR_RPC_FALLBACK_URL, ['https:', 'http:']),
    NEAR_OPS_ACCOUNT: optional(),
    NEAR_OPS_KEY: optional(),
    NEAR_CONTRACT_SKILLS: nearAccount(ENV_DEFAULTS.NEAR_CONTRACT_SKILLS),
    NEAR_CONTRACT_MARKET: nearAccount(ENV_DEFAULTS.NEAR_CONTRACT_MARKET),
    NEAR_CONTRACT_REGISTRY: nearAccount(ENV_DEFAULTS.NEAR_CONTRACT_REGISTRY),
    NEAR_CONTRACT_DEPOSITS: nearAccount(ENV_DEFAULTS.NEAR_CONTRACT_DEPOSITS),
    NEAR_CONTRACT_SEASONS: nearAccount(ENV_DEFAULTS.NEAR_CONTRACT_SEASONS),
    NEAR_CONTRACT_BADGES: nearAccount(ENV_DEFAULTS.NEAR_CONTRACT_BADGES),
    /**
     * The NEP-245 cosmetics contract (contracts/cosmetics, not deployed yet). Unset (the default):
     * cosmetics stay credits-only. Set, with the ops signer: bought skins, trails and nameplates
     * are also minted to the player's linked NEAR account, and ownership is read from the chain.
     */
    NEAR_CONTRACT_COSMETICS: optional()
      .transform((v) => v?.trim())
      .refine(
        (v) => v === undefined || /^(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/.test(v),
        { message: 'must be a NEAR account id' },
      ),
    /**
     * `true`: agent rentals are paid through `market.rent` from the renter's wallet (needs the
     * market redeployed with `rent`, contracts/market/README.md). Off: they are paid in credits.
     */
    NEAR_RENTALS_ONCHAIN: z
      .enum(['true', 'false', ''])
      .optional()
      .transform((v) => v === 'true'),
    /**
     * Gasless onboarding (NEP-366 meta-transactions, docs/legacy-near/gasless.md): the api relays players'
     * signed delegate actions from this account, which pays the gas. Both unset (the default): off.
     */
    RELAYER_ACCOUNT_ID: optional(),
    RELAYER_PRIVATE_KEY: optional(),
    /** Relayed transactions each NEAR account gets for free (default 3). */
    RELAYER_FREE_TXS: z
      .string()
      .optional()
      .transform((v, ctx) => {
        if (v === undefined || v.trim() === '') return ENV_DEFAULTS.RELAYER_FREE_TXS;
        const n = Number(v);
        if (!Number.isSafeInteger(n) || n < 0 || n > 100) {
          ctx.addIssue({ code: 'custom', message: 'must be a whole number from 0 to 100' });
          return z.NEVER;
        }
        return n;
      }),
    /**
     * Agent accounts (docs/legacy-near/agent-accounts.md): the parent account that creates each agent's own
     * NEAR account (`<agent>.<parent>`) and its full-access key. Both unset: the feature is off.
     * CUSTODIAL: the server holds every agent account's key (sealed with the KEK).
     */
    AGENT_ACCOUNTS_PARENT: optional().refine(
      (v) => v === undefined || /^(([a-z\d]+[-_])*[a-z\d]+\.)*([a-z\d]+[-_])*[a-z\d]+$/.test(v.trim()),
      { message: 'must be a NEAR account id' },
    ),
    AGENT_ACCOUNTS_PARENT_KEY: optional(),
    CREDITS_PER_NEAR: z
      .string()
      .optional()
      .transform((v, ctx) => {
        if (v === undefined || v.trim() === '') return ENV_DEFAULTS.CREDITS_PER_NEAR;
        const n = Number(v);
        if (!Number.isSafeInteger(n) || n < 1) {
          ctx.addIssue({ code: 'custom', message: 'must be a whole number ≥ 1' });
          return z.NEVER;
        }
        return n;
      }),
    /** Daily model spend (USD, all instances) that raises `cost_alert` logs at 50/80/100%; 0 = off. */
    COST_ALERT_DAILY_USD: z
      .string()
      .optional()
      .transform((v, ctx) => {
        if (v === undefined || v.trim() === '') return ENV_DEFAULTS.COST_ALERT_DAILY_USD;
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) {
          ctx.addIssue({ code: 'custom', message: 'must be a number of USD ≥ 0' });
          return z.NEVER;
        }
        return n;
      }),
    /** api: bearer token for GET /ops/stats (the operator dashboard); unset turns the route off. */
    OPS_TOKEN: optional().refine((v) => v === undefined || v.trim().length >= 32, {
      message: 'must be at least 32 characters',
    }),
    API_PORT: port(ENV_DEFAULTS.API_PORT),
    REALTIME_PORT: port(ENV_DEFAULTS.REALTIME_PORT),
    PUBLIC_API_URL: url(ENV_DEFAULTS.PUBLIC_API_URL, ['http:', 'https:']),
    PUBLIC_WS_URL: url(ENV_DEFAULTS.PUBLIC_WS_URL, ['ws:', 'wss:']),
  })
  .superRefine((env, ctx) => {
    try {
      resolveDbConnection(env.DATABASE_URL, {
        DATABASE_SSL: env.DATABASE_SSL,
        DATABASE_SSL_CA: env.DATABASE_SSL_CA,
        DATABASE_POOL_MAX: env.DATABASE_POOL_MAX,
      });
    } catch (err) {
      if (!(err instanceof DbConfigError)) throw err;
      const path = /^DATABASE_POOL_MAX/.test(err.message)
        ? 'DATABASE_POOL_MAX'
        : /needs a CA/.test(err.message)
          ? 'DATABASE_SSL_CA'
          : /^DATABASE_SSL/.test(err.message)
            ? 'DATABASE_SSL'
            : 'DATABASE_URL';
      ctx.addIssue({ code: 'custom', path: [path], message: err.message.replace(/^[A-Z_]+ /, '') });
    }
    if (env.AUTH_MODE === 'privy') {
      if (!env.PRIVY_APP_ID)
        ctx.addIssue({
          code: 'custom',
          path: ['PRIVY_APP_ID'],
          message: 'required when AUTH_MODE=privy',
        });
      if (!env.PRIVY_VERIFICATION_KEY)
        ctx.addIssue({
          code: 'custom',
          path: ['PRIVY_VERIFICATION_KEY'],
          message: 'required when AUTH_MODE=privy',
        });
    }
    try {
      parseModelCatalog(env.LLM_MODELS, env.LLM_MODEL);
    } catch (err) {
      if (!(err instanceof ModelCatalogError)) throw err;
      ctx.addIssue({ code: 'custom', path: ['LLM_MODELS'], message: err.message.replace(/^LLM_MODELS: /, '') });
    }
    if (!!env.NEAR_OPS_ACCOUNT !== !!env.NEAR_OPS_KEY)
      ctx.addIssue({
        code: 'custom',
        path: ['NEAR_OPS_KEY'],
        message: 'NEAR_OPS_ACCOUNT and NEAR_OPS_KEY are set together',
      });
    if (!!env.AGENT_ACCOUNTS_PARENT !== !!env.AGENT_ACCOUNTS_PARENT_KEY)
      ctx.addIssue({
        code: 'custom',
        path: ['AGENT_ACCOUNTS_PARENT_KEY'],
        message: 'AGENT_ACCOUNTS_PARENT and AGENT_ACCOUNTS_PARENT_KEY are set together',
      });
    if (env.AGENT_ACCOUNTS_PARENT && env.AGENT_ACCOUNTS_PARENT.trim().length > 64 - 31)
      ctx.addIssue({
        code: 'custom',
        path: ['AGENT_ACCOUNTS_PARENT'],
        message: 'must be at most 33 characters (agent accounts are <agent id>.<parent>, 64 at most)',
      });
    if (
      env.AGENT_ACCOUNTS_PARENT_KEY &&
      !/^ed25519:[1-9A-HJ-NP-Za-km-z]{40,100}$/.test(env.AGENT_ACCOUNTS_PARENT_KEY.trim())
    )
      ctx.addIssue({
        code: 'custom',
        path: ['AGENT_ACCOUNTS_PARENT_KEY'],
        message: 'must be an ed25519:<base58> secret key',
      });
    if (env.NEAR_OPS_KEY && !/^ed25519:[1-9A-HJ-NP-Za-km-z]{40,100}$/.test(env.NEAR_OPS_KEY))
      ctx.addIssue({
        code: 'custom',
        path: ['NEAR_OPS_KEY'],
        message: 'must be an ed25519:<base58> secret key',
      });
    if (!!env.RELAYER_ACCOUNT_ID !== !!env.RELAYER_PRIVATE_KEY)
      ctx.addIssue({
        code: 'custom',
        path: ['RELAYER_PRIVATE_KEY'],
        message: 'RELAYER_ACCOUNT_ID and RELAYER_PRIVATE_KEY are set together',
      });
    if (env.RELAYER_PRIVATE_KEY && !/^ed25519:[1-9A-HJ-NP-Za-km-z]{40,100}$/.test(env.RELAYER_PRIVATE_KEY))
      ctx.addIssue({
        code: 'custom',
        path: ['RELAYER_PRIVATE_KEY'],
        message: 'must be an ed25519:<base58> secret key',
      });
  });

export type EnvConfig = z.output<typeof envSchema>;

export interface ServerConfig extends EnvConfig {
  /** SKILL_KEK decoded (the built-in dev key when unset). */
  kek: Uint8Array;
  /** Which wrapper seals new data keys: SKILL_KEK (or the dev key), or Cloud KMS SKILL_KEK_KMS. */
  kekMode: 'local' | 'kms';
  /** True when new skills are sealed with the public dev KEK (refuse to treat data as production). */
  devKek: boolean;
  /** Startup warnings for the app to log loudly (never contain secret values). */
  warnings: string[];
  /** NEAR_ENABLED: the legacy NEAR integration is on (off by default; skirm runs on Zama). */
  nearEnabled: boolean;
  /** NEAR on and its ops signer configured → Near* adapters, else Noop*. */
  nearOpsConfigured: boolean;
  /** RPC endpoints in order of preference. */
  nearRpcUrls: string[];
  /** The model catalog (LLM_MODELS parsed): LLM_MODEL first at 1.0x. */
  llmModels: ModelChoice[];
}

export class ConfigError extends Error {
  constructor(readonly issues: { path: string; message: string }[]) {
    super(`invalid environment: ${issues.map((i) => `${i.path} ${i.message}`).join('; ')}`);
    this.name = 'ConfigError';
  }
}

function decodeKek(v: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return undefined;
  const b = Buffer.from(v, 'base64');
  return b.length === 32 ? new Uint8Array(b) : undefined;
}

/** Parses the environment. Error messages name variables, never their values. */
export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const res = envSchema.safeParse(env);
  if (!res.success) {
    throw new ConfigError(
      res.error.issues.map((i) => ({ path: i.path.join('.') || '(env)', message: i.message })),
    );
  }
  const c = res.data;
  const skillKek = c.SKILL_KEK?.trim();
  const kekMode = !skillKek && c.SKILL_KEK_KMS ? 'kms' : 'local';
  const devKek = kekMode === 'local' && (!skillKek || skillKek === DEV_SKILL_KEK);
  const warnings: string[] = [];
  const devAllowed = c.ALLOW_DEV_IN_PRODUCTION === 'true';
  if (c.NODE_ENV === 'production' && !devAllowed) {
    const issues: { path: string; message: string }[] = [];
    if (c.AUTH_MODE === 'dev')
      issues.push({ path: 'AUTH_MODE', message: 'dev in production trusts x-dev-user and dev: payment hashes; use privy (or ALLOW_DEV_IN_PRODUCTION=true for a local stack)' });
    if (devKek)
      issues.push({ path: 'SKILL_KEK', message: 'the public built-in dev key in production leaves skill prompts unprotected; set SKILL_KEK_KMS (or ALLOW_DEV_IN_PRODUCTION=true for a local stack)' });
    if (issues.length) throw new ConfigError(issues);
  }
  if (devKek && c.NODE_ENV === 'production')
    warnings.push(
      'SKILL_KEK is the public built-in dev key and SKILL_KEK_KMS is unset: skill prompts are NOT ' +
        'protected. Fine for the local docker run; set SKILL_KEK_KMS (or a real SKILL_KEK) anywhere else.',
    );
  const nearFlag = c.NEAR_ENABLED?.trim();
  const nearEnabled = nearFlag === '1' || nearFlag === 'true';
  // NEAR off: drop every NEAR credential so all NEAR adapters fall back to Noop (no NEAR writes).
  const nearOff = nearEnabled
    ? {}
    : {
        NEAR_OPS_ACCOUNT: undefined,
        NEAR_OPS_KEY: undefined,
        RELAYER_ACCOUNT_ID: undefined,
        RELAYER_PRIVATE_KEY: undefined,
        NEAR_CONTRACT_COSMETICS: undefined,
      };
  return {
    ...c,
    ...nearOff,
    nearEnabled,
    SKILL_KEK: skillKek,
    SKILL_KEK_KMS: c.SKILL_KEK_KMS?.trim(),
    LLM_BASE_URL: c.LLM_BASE_URL.replace(/\/+$/, ''),
    LLM_API_KEY: (c.LLM_API_KEY ?? c.OPENROUTER_API_KEY)?.trim(),
    LLM_PLANNER_MODEL: c.LLM_PLANNER_MODEL?.trim() ?? c.LLM_MODEL,
    kek: decodeKek(skillKek ?? DEV_SKILL_KEK)!,
    kekMode,
    devKek,
    warnings,
    nearOpsConfigured: nearEnabled && !!(c.NEAR_OPS_ACCOUNT && c.NEAR_OPS_KEY),
    nearRpcUrls: [...new Set([c.NEAR_RPC_URL, c.NEAR_RPC_FALLBACK_URL])],
    llmModels: parseModelCatalog(c.LLM_MODELS, c.LLM_MODEL),
    AGENT_ACCOUNTS_PARENT: nearEnabled ? c.AGENT_ACCOUNTS_PARENT?.trim() : undefined,
    AGENT_ACCOUNTS_PARENT_KEY: nearEnabled ? c.AGENT_ACCOUNTS_PARENT_KEY?.trim() : undefined,
  };
}
