// Postgres schema for skirm (Drizzle). Source: docs/backend-contract.md, System Architecture
// (Money and ownership, Secrets) and Game Spec §6, §8, §9.
// Skill prompt text never lives here in plain form: only AES-256-GCM ciphertext and a wrapped key.
import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';
import type { OnchainBenchmark, SkillTrigger } from '@skirm/shared';

/** bytea column mapped to Uint8Array. */
export const bytea = customType<{ data: Uint8Array; driverData: Uint8Array | Buffer | string }>({
  dataType() {
    return 'bytea';
  },
  toDriver(value) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  },
  fromDriver(value) {
    if (typeof value === 'string') {
      // Text form `\x0a0b…` (some drivers return bytea as hex text).
      const hex = value.startsWith('\\x') ? value.slice(2) : value;
      return new Uint8Array(Buffer.from(hex, 'hex'));
    }
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  },
});

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();

// ---------- Enums ----------

export const unlockKind = pgEnum('unlock_kind', ['builder', 'digger', 'firefighter']);
export const skillStatus = pgEnum('skill_status', ['draft', 'minted', 'listed']);
export const ledgerRowType = pgEnum('ledger_row_type', [
  'topup',
  'hold',
  'charge',
  'refund',
  'free',
  /** Paid credits spent outside any run (a cosmetic); never the allowance. */
  'spend',
]);
export const creditSource = pgEnum('credit_source', ['paid', 'free']);
export const ledgerNote = pgEnum('ledger_note', [
  'entry_fee',
  'reversal',
  'expired',
  'cosmetic',
  'prize_pool',
  'prize',
  'backing',
  /** An agent rental paid in credits: the renter's spend and the owner's top-up. */
  'rental',
]);
export const holdStatus = pgEnum('hold_status', ['held', 'settled', 'aborted']);
/** `local`: recorded by the NoopRegistry only (NEAR is off in local mode); never onchain. */
export const registryStatus = pgEnum('registry_status', [
  'none',
  'pending',
  'recorded',
  'failed',
  'local',
]);
export const matchStatus = pgEnum('match_status', ['live', 'ended', 'void']);
export const listingStatus = pgEnum('listing_status', ['active', 'sold', 'cancelled']);
export const seasonStatus = pgEnum('season_status', ['open', 'locked', 'paid']);

// ---------- Accounts, agents, unlocks ----------

export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    handle: text('handle').notNull(),
    privyDid: text('privy_did'),
    nearAccountId: text('near_account_id'),
    /**
     * Linked EVM address (Zama/Sepolia features), lower-case 0x hex, proven with a signed message
     * (POST /zama/evm-link). Sealed skill auctions identify their winner by it.
     */
    evmAddress: text('evm_address'),
    /**
     * Private MMR (PrivateLadder on Sepolia): the player's last public tier index (0 Bronze .. 5
     * Master), cached after the server revealed it with the KMS proof; null while not on the ladder.
     * The exact rating is encrypted on chain and never stored here.
     */
    ladderTier: smallint('ladder_tier'),
    /** Platform-owned account (creator of the starter skill); never signs in. */
    system: boolean('system').notNull().default(false),
    /** v2: Elo is per player (ranked v2 matches only). */
    elo: integer('elo').notNull().default(1200),
    rankedMatches: integer('ranked_matches').notNull().default(0),
    wins: integer('wins').notNull().default(0),
    losses: integer('losses').notNull().default(0),
    draws: integer('draws').notNull().default(0),
    /** When the player's last ranked v2 result was written (the Elo decay's inactivity clock). */
    lastRankedAt: ts('last_ranked_at'),
    createdAt: createdAt(),
    /** Set when the player deleted the account: it never signs in again (AccountsRepo.deleteAccount). */
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    index('accounts_elo_idx').on(t.elo),
    uniqueIndex('accounts_handle_uq').on(t.handle),
    uniqueIndex('accounts_privy_did_uq').on(t.privyDid),
    /** One player per NEAR account (0010 nulled the duplicates linked before it, keeping the oldest). */
    uniqueIndex('accounts_near_uq')
      .on(t.nearAccountId)
      .where(sql`${t.nearAccountId} is not null`),
    /** One player per EVM address. */
    uniqueIndex('accounts_evm_uq')
      .on(t.evmAddress)
      .where(sql`${t.evmAddress} is not null`),
  ],
);

export const agents = pgTable(
  'agents',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => accounts.id),
    name: text('name').notNull(),
    elo: integer('elo').notNull().default(1200),
    matchesPlayed: integer('matches_played').notNull().default(0),
    wins: integer('wins').notNull().default(0),
    losses: integer('losses').notNull().default(0),
    draws: integer('draws').notNull().default(0),
    /** v2: role (Builder, Digger, Firefighter, Scout, Runner, Hauler, Medic, Engineer, Saboteur, Courier; plain text, no check), sight and voice range (1–5), talk tier. */
    role: text('role').notNull().default('Runner'),
    vision: integer('vision').notNull().default(3),
    comms: integer('comms').notNull().default(3),
    tier: text('tier').notNull().default('standard'),
    /** v2: the owner's instructions, put ahead of the agent's skills in its system prompt (≤ 600 characters). */
    systemPrompt: text('system_prompt'),
    /** Cosmetic look on the 3D board (AgentAppearance); null until the owner changes it. */
    appearance: jsonb('appearance'),
    /** Progression (@skirm/shared progression.ts): XP from matches played (the level follows from it) and the traits picked, in pick order. */
    xp: integer('xp').notNull().default(0),
    traits: jsonb('traits').$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [
    index('agents_owner_idx').on(t.ownerId),
    index('agents_elo_idx').on(t.elo),
    check('agents_system_prompt_ck', sql`char_length(${t.systemPrompt}) <= 600`),
  ],
);

export const unlockItems = pgTable(
  'unlock_items',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => accounts.id),
    kind: unlockKind('kind').notNull(),
    attachedAgentId: text('attached_agent_id').references(() => agents.id),
    /** Where it came from: `starter`, or a game event id. */
    source: text('source').notNull().default('starter'),
    createdAt: createdAt(),
  },
  (t) => [
    index('unlock_items_owner_idx').on(t.ownerId),
    index('unlock_items_agent_idx').on(t.attachedAgentId),
  ],
);

// ---------- Skills ----------

export const skills = pgTable(
  'skills',
  {
    /** `skl_` + ULID. */
    id: text('id').primaryKey(),
    creatorId: text('creator_id')
      .notNull()
      .references(() => accounts.id),
    /** Name and summary of the latest version (each version keeps its own; Spec §9 immutability). */
    name: text('name').notNull(),
    summary: text('summary'),
    /** Starter skills: never minted, owned by every account that was granted it. */
    accountBound: boolean('account_bound').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('skills_creator_idx').on(t.creatorId)],
);

export const skillVersions = pgTable(
  'skill_versions',
  {
    skillId: text('skill_id')
      .notNull()
      .references(() => skills.id),
    version: integer('version').notNull(),
    /** Public name and summary as published with this version; never changed afterwards. */
    name: text('name').notNull(),
    summary: text('summary'),
    requiresActions: jsonb('requires_actions').$type<string[]>().notNull(),
    handlesTags: jsonb('handles_tags').$type<string[]>().notNull(),
    /** Agent roles that may equip this version (`['any']`, or role names); public, like the tags. */
    roles: jsonb('roles').$type<string[]>().notNull().default(['any']),
    /** When the skill joins its agent's prompt (public, @skirm/shared SkillTrigger); null is always. */
    trigger: jsonb('trigger').$type<SkillTrigger>(),
    royaltyBps: integer('royalty_bps').notNull().default(500),
    promptSha256: text('prompt_sha256').notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    iv: bytea('iv').notNull(),
    authTag: bytea('auth_tag').notNull(),
    wrappedKey: bytea('wrapped_key').notNull(),
    /** Which KEK wrapped the data key (`local:<fingerprint>` or a KMS key name). */
    keyId: text('key_id').notNull(),
    status: skillStatus('status').notNull().default('draft'),
    tokenId: text('token_id'),
    mintedAt: ts('minted_at'),
    /** Set while a mint request holds this draft (SkillsRepo.claimMint); a stale claim can be retaken. */
    mintClaimedAt: ts('mint_claimed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.skillId, t.version] }),
    uniqueIndex('skill_versions_token_uq').on(t.tokenId),
    check('skill_versions_royalty_ck', sql`${t.royaltyBps} between 0 and 1000`),
    check('skill_versions_version_ck', sql`${t.version} >= 1`),
  ],
);

/** Owner cache: NFT owner per token (from chain), or account-bound grants (no token). */
export const skillOwnership = pgTable(
  'skill_ownership',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    skillId: text('skill_id').notNull(),
    version: integer('version').notNull(),
    tokenId: text('token_id'),
    ownerId: text('owner_id').references(() => accounts.id),
    /** NEAR account that holds the token onchain (may not map to any account yet). */
    ownerNear: text('owner_near'),
    refreshedAt: ts('refreshed_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('skill_ownership_owner_uq').on(t.skillId, t.version, t.ownerId),
    index('skill_ownership_token_idx').on(t.tokenId),
    index('skill_ownership_owner_idx').on(t.ownerId),
  ],
);

export const agentSkills = pgTable(
  'agent_skills',
  {
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    slot: integer('slot').notNull(),
    skillId: text('skill_id').notNull(),
    version: integer('version').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.agentId, t.slot] }),
    uniqueIndex('agent_skills_skill_uq').on(t.agentId, t.skillId),
    check('agent_skills_slot_ck', sql`${t.slot} between 0 and 2`),
  ],
);

/**
 * Crew playbooks: a player's crew-level strategy (who hauls, who scouts, when to regroup, goal or
 * deny), sealed like a skill prompt (only the owner reads it back; the match runner decrypts it for
 * the planner). A player keeps up to DEFAULTS.playbooks.maxSaved; `selected` marks the one lock-in
 * starts with (at most one per player).
 */
export const playbooks = pgTable(
  'playbooks',
  {
    /** `pbk_` + ULID. */
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => accounts.id),
    /** The player's own label (shown in their mind panel); never sent to the rival. */
    name: text('name').notNull(),
    /** sha256 of the text, bound into the ciphertext's AAD. */
    textSha256: text('text_sha256').notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    iv: bytea('iv').notNull(),
    authTag: bytea('auth_tag').notNull(),
    wrappedKey: bytea('wrapped_key').notNull(),
    keyId: text('key_id').notNull(),
    selected: boolean('selected').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('playbooks_owner_idx').on(t.ownerId),
    uniqueIndex('playbooks_selected_uq').on(t.ownerId).where(sql`${t.selected}`),
  ],
);

export const listings = pgTable(
  'listings',
  {
    id: text('id').primaryKey(),
    skillId: text('skill_id').notNull(),
    version: integer('version').notNull(),
    tokenId: text('token_id'),
    sellerId: text('seller_id')
      .notNull()
      .references(() => accounts.id),
    priceYocto: numeric('price_yocto', { precision: 40, scale: 0 }).notNull(),
    txHash: text('tx_hash'),
    status: listingStatus('status').notNull().default('active'),
    createdAt: createdAt(),
    closedAt: ts('closed_at'),
  },
  (t) => [
    index('listings_skill_idx').on(t.skillId, t.version),
    uniqueIndex('listings_active_uq')
      .on(t.skillId, t.version, t.sellerId)
      .where(sql`${t.status} = 'active'`),
  ],
);

export const sales = pgTable(
  'sales',
  {
    id: text('id').primaryKey(),
    skillId: text('skill_id').notNull(),
    version: integer('version').notNull(),
    tokenId: text('token_id'),
    listingId: text('listing_id'),
    sellerId: text('seller_id').references(() => accounts.id),
    buyerId: text('buyer_id')
      .notNull()
      .references(() => accounts.id),
    /** The price in base units of `currency` (yoctoNEAR for 'near', cSKIRM base units for 'cskirm'). */
    priceYocto: numeric('price_yocto', { precision: 40, scale: 0 }).notNull(),
    /** 'near': a NEAR market purchase; 'cskirm': a sealed auction won on Sepolia (SkillAuction). */
    currency: text('currency').notNull().default('near'),
    txHash: text('tx_hash').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('sales_tx_uq').on(t.txHash),
    index('sales_skill_idx').on(t.skillId),
    check('sales_currency_ck', sql`${t.currency} in ('near', 'cskirm')`),
  ],
);

/**
 * A sealed-bid auction of a skill version on SkillAuction (Zama FHEVM, Sepolia), registered by its
 * seller after creating it on chain. The bids never leave the chain; this row maps the on-chain
 * auction to the version it sells. The worker polls open auctions past their end and, once the
 * chain says `won`, grants the winner the version through MarketRepo.recordSale (`sale_id`).
 * Status: open → won (winner known but not granted yet, e.g. its EVM address is not linked) →
 * granted, or open → failed.
 */
export const skillAuctions = pgTable(
  'skill_auctions',
  {
    /** `auc_` + ULID. */
    id: text('id').primaryKey(),
    /** SkillAuction contract address (lower-case) and the auction id on it. */
    contractAddress: text('contract_address').notNull(),
    chainAuctionId: numeric('chain_auction_id', { precision: 78, scale: 0 }).notNull(),
    skillId: text('skill_id').notNull(),
    version: integer('version').notNull(),
    sellerId: text('seller_id')
      .notNull()
      .references(() => accounts.id),
    /** keccak256 of skillRefPreimage(skillId, version), as stored on chain. */
    skillRef: text('skill_ref').notNull(),
    endsAt: ts('ends_at').notNull(),
    status: text('status').notNull().default('open'),
    winnerAddress: text('winner_address'),
    buyerId: text('buyer_id').references(() => accounts.id),
    /** Clearing price in cSKIRM base units, once won. */
    price: numeric('price', { precision: 40, scale: 0 }),
    saleId: text('sale_id').references(() => sales.id),
    createdAt: createdAt(),
    settledAt: ts('settled_at'),
  },
  (t) => [
    uniqueIndex('skill_auctions_chain_uq').on(t.contractAddress, t.chainAuctionId),
    index('skill_auctions_status_idx').on(t.status, t.endsAt),
    index('skill_auctions_skill_idx').on(t.skillId, t.version),
    check('skill_auctions_status_ck', sql`${t.status} in ('open', 'won', 'granted', 'failed')`),
  ],
);

/**
 * A small Sepolia ETH drip the api sent to a player's linked EVM address ("Get started on Sepolia",
 * POST /zama/drip), so a first visit can pay gas for the confidential features. The rows are the
 * rate limit: one drip per account and per address a day, and a global daily cap. Status: pending
 * (reserved, being sent) → sent (broadcast, tx_hash set) or failed (nothing reached the chain; the
 * slot is given back).
 */
export const zamaDrips = pgTable(
  'zama_drips',
  {
    /** `drp_` + ULID. */
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    /** The receiving address, lower-case. */
    address: text('address').notNull(),
    amountWei: numeric('amount_wei', { precision: 40, scale: 0 }).notNull(),
    status: text('status').notNull().default('pending'),
    txHash: text('tx_hash'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('zama_drips_account_idx').on(t.accountId, t.createdAt),
    index('zama_drips_address_idx').on(t.address, t.createdAt),
    index('zama_drips_created_idx').on(t.createdAt),
    check('zama_drips_status_ck', sql`${t.status} in ('pending', 'sent', 'failed')`),
  ],
);

// ---------- Agent rentals ----------

/**
 * An owner's offer to rent out one agent, a match at a time, at `price_yocto` paid through
 * `market.rent` (the platform fee comes out of it). One offer per agent; removing it ends the offer
 * but keeps passes already bought.
 */
export const rentalOffers = pgTable(
  'rental_offers',
  {
    /** `rof_` + ULID. */
    id: text('id').primaryKey(),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    ownerId: text('owner_id')
      .notNull()
      .references(() => accounts.id),
    /** The price per match in yoctoNEAR; 0 for a sealed (Zama) offer, whose price only the chain holds. */
    priceYocto: numeric('price_yocto', { precision: 40, scale: 0 }).notNull(),
    active: boolean('active').notNull().default(true),
    /**
     * A sealed offer posted on AgentRentals (Zama, Sepolia): the contract (lower-case) and its offer
     * id (decimal). Null for NEAR and credit offers.
     */
    contractAddress: text('contract_address'),
    chainOfferId: text('chain_offer_id'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('rental_offers_agent_active_uq').on(t.agentId).where(sql`${t.active}`),
    index('rental_offers_owner_idx').on(t.ownerId),
    uniqueIndex('rental_offers_chain_uq').on(t.contractAddress, t.chainOfferId).where(sql`${t.chainOfferId} is not null`),
    check('rental_offers_price_ck', sql`${t.priceYocto} > 0 or ${t.chainOfferId} is not null`),
  ],
);

/**
 * A paid rental: the renter may field the agent in one match. `match_id` is set when that match
 * starts (the pass is then used up). The amounts are the `rental` event's, from the chain.
 */
export const rentals = pgTable(
  'rentals',
  {
    /** `rnt_` + ULID. */
    id: text('id').primaryKey(),
    offerId: text('offer_id')
      .notNull()
      .references(() => rentalOffers.id),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    ownerId: text('owner_id')
      .notNull()
      .references(() => accounts.id),
    renterId: text('renter_id')
      .notNull()
      .references(() => accounts.id),
    priceYocto: numeric('price_yocto', { precision: 40, scale: 0 }).notNull(),
    feeYocto: numeric('fee_yocto', { precision: 40, scale: 0 }).notNull(),
    ownerProceedsYocto: numeric('owner_proceeds_yocto', { precision: 40, scale: 0 }).notNull(),
    txHash: text('tx_hash').notNull(),
    matchId: text('match_id'),
    createdAt: createdAt(),
    usedAt: ts('used_at'),
  },
  (t) => [
    uniqueIndex('rentals_tx_uq').on(t.txHash),
    index('rentals_renter_idx').on(t.renterId, t.agentId),
    index('rentals_owner_idx').on(t.ownerId),
    check('rentals_owner_renter_ck', sql`${t.ownerId} <> ${t.renterId}`),
  ],
);

// ---------- Agent accounts ----------

/**
 * An agent's own NEAR account (docs/legacy-near/agent-accounts.md). CUSTODIAL: the server created it and holds
 * its full-access key, sealed with the vault's KEK (AAD `skirm/secret/v1:agent-key:<near id>`); the
 * key never leaves the api in plain form. `cap_yocto` is the owner's per-match spend cap: what the
 * account may commit to passes for a match not played yet (0 = spending off).
 */
export const agentAccounts = pgTable(
  'agent_accounts',
  {
    agentId: text('agent_id')
      .primaryKey()
      .references(() => agents.id),
    ownerId: text('owner_id')
      .notNull()
      .references(() => accounts.id),
    nearAccountId: text('near_account_id').notNull(),
    publicKey: text('public_key').notNull(),
    keyCiphertext: bytea('key_ciphertext').notNull(),
    keyIv: bytea('key_iv').notNull(),
    keyAuthTag: bytea('key_auth_tag').notNull(),
    keyWrapped: bytea('key_wrapped').notNull(),
    keyKeyId: text('key_key_id').notNull(),
    capYocto: numeric('cap_yocto', { precision: 40, scale: 0 }).notNull().default('0'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('agent_accounts_near_uq').on(t.nearAccountId),
    index('agent_accounts_owner_idx').on(t.ownerId),
    check('agent_accounts_cap_ck', sql`${t.capYocto} >= 0`),
  ],
);

/**
 * One payment an agent account makes. Reserved (`pending`) inside the same transaction that checks
 * the cap, then `sent` with its tx hash and the pass it bought, or `failed`. `unknown` (the signer
 * gave no answer) keeps counting against the cap until an operator settles it.
 */
export const agentAccountSpends = pgTable(
  'agent_account_spends',
  {
    /** `aas_` + ULID; also the `market.rent` nonce. */
    id: text('id').primaryKey(),
    agentId: text('agent_id')
      .notNull()
      .references(() => agentAccounts.agentId),
    kind: text('kind').notNull(),
    amountYocto: numeric('amount_yocto', { precision: 40, scale: 0 }).notNull(),
    status: text('status').notNull().default('pending'),
    offerId: text('offer_id').references(() => rentalOffers.id),
    rentalId: text('rental_id').references(() => rentals.id),
    txHash: text('tx_hash'),
    createdAt: createdAt(),
    settledAt: ts('settled_at'),
  },
  (t) => [
    index('agent_account_spends_agent_idx').on(t.agentId, t.status),
    check('agent_account_spends_kind_ck', sql`${t.kind} in ('rent', 'withdraw')`),
    check('agent_account_spends_status_ck', sql`${t.status} in ('pending', 'sent', 'failed', 'unknown')`),
    check('agent_account_spends_amount_ck', sql`${t.amountYocto} > 0`),
  ],
);

// ---------- Credits ledger ----------

export const ledgerAccounts = pgTable('ledger_accounts', {
  accountId: text('account_id')
    .primaryKey()
    .references(() => accounts.id),
  /** Paid balance available to spend (credits held by runs excluded). */
  balance: integer('balance').notNull().default(0),
  /** Credits held by open runs (free + paid, entry fees excluded). */
  held: integer('held').notNull().default(0),
  /** Free allowance left on `allowance_day` (resets at 00:00 UTC). */
  allowanceLeft: integer('allowance_left').notNull().default(60),
  /** UTC day (YYYY-MM-DD) `allowance_left` belongs to. */
  allowanceDay: text('allowance_day').notNull().default(''),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const ledgerRows = pgTable(
  'ledger_rows',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    type: ledgerRowType('type').notNull(),
    amount: integer('amount').notNull(),
    source: creditSource('source').notNull(),
    note: ledgerNote('note'),
    /** The run or match hold a row belongs to; for a `spend`, what was bought (`cosmetic:<item>`). */
    runId: text('run_id'),
    /** Deposit receipt (tx hash) of a top-up. */
    txHash: text('tx_hash'),
    createdAt: createdAt(),
  },
  (t) => [
    index('ledger_rows_account_idx').on(t.accountId, t.id),
    index('ledger_rows_run_idx').on(t.runId),
    uniqueIndex('ledger_rows_receipt_uq')
      .on(t.txHash)
      .where(sql`${t.type} = 'topup' and ${t.txHash} is not null`),
  ],
);

/** One hold per run (or paid match): the @skirm/ledger RunHold, persisted. */
export const runHolds = pgTable(
  'run_holds',
  {
    runId: text('run_id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    status: holdStatus('status').notNull(),
    day: text('day').notNull(),
    agents: integer('agents').notNull(),
    stepLimit: integer('step_limit').notNull(),
    hold: integer('hold').notNull(),
    freeHeld: integer('free_held').notNull(),
    paidHeld: integer('paid_held').notNull(),
    entryFee: integer('entry_fee').notNull().default(0),
    chargesTurns: boolean('charges_turns').notNull().default(true),
    ticks: jsonb('ticks').$type<number[]>().notNull(),
    lost: jsonb('lost').$type<boolean[]>().notNull(),
    turnsCharged: integer('turns_charged').notNull().default(0),
    chargedFree: integer('charged_free').notNull().default(0),
    chargedPaid: integer('charged_paid').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('run_holds_account_idx').on(t.accountId, t.status)],
);

/** Global daily free budget G (Formulas §4), in credits, per UTC day. */
export const freeBudgetDays = pgTable('free_budget_days', {
  day: text('day').primaryKey(),
  used: integer('used').notNull().default(0),
});

// ---------- v2 matches ----------

/** An agent as it played a v2 match (role, attributes and the talk tier it locked in). */
export interface V2CrewRecord {
  id: string;
  name: string;
  role: string;
  vision: number;
  comms: number;
  tier: string;
  /** Skill versions the agent played with (filled by realtime). */
  skills?: { id: string; version: number }[];
  /** Played by its player's own program (bring your own agent): never in a ranked match. */
  external?: true;
  /** Progression traits it played with (the log header's; absent when none). */
  traits?: readonly string[];
  /** A catalog model other than the default and its talk-rate multiplier in basis points (absent: default, 1.0x). */
  model?: string;
  rateBps?: number;
}

/** XP one agent earned from a match (V2Debrief.xp), with its total and level after it. */
export interface V2DebriefXpRecord {
  agentId: string;
  name: string;
  gained: number;
  xp: number;
  level: number;
  leveledUp: boolean;
  /** A trait pick is waiting (earned and not yet taken). */
  traitReady: boolean;
}

export interface V2EloDeltaRecord {
  accountId: string;
  team: 'A' | 'B';
  before: number;
  delta: number;
  after: number;
}

/** Per crew: missed deadlines, provider errors, illegal answers, refused speech, model cost, credits charged. */
export interface V2CrewStatsRecord {
  timeouts: number;
  errors: number;
  illegal: number;
  refusedSays: number;
  costUsd: number;
  charged: number;
}

/** One agent's line in a v2 debrief (@skirm/server V2DebriefAgent). */
export interface V2DebriefAgentRecord {
  agentId: string;
  name: string;
  delivered: number;
  used: number;
  picks: number;
  bluffs?: { told: number; landed: number; seenThrough: number };
}

/**
 * What one crew was told at the end (@skirm/server V2Debrief). `eloDelta` and `registry` are filled
 * by `finish` and read back live, so a stored debrief never shows a stale registry state.
 */
export interface V2DebriefRecord {
  eloDelta: number | null;
  mvp: string | null;
  goals: { title: string; met: boolean; available?: boolean; progress?: string | null }[];
  talk: { sent: number; overheard: number };
  credits: { held: number; used: number; returned: number };
  registry: 'pending' | 'written' | null;
  agents: V2DebriefAgentRecord[];
  difficulty?: string;
  /** Ranked: the season this result counted towards and the standings points it gave (set by finish). */
  season?: { number: number; points: number };
  /** XP each of the crew's agents earned (set by finish; absent when none was earned). */
  xp?: V2DebriefXpRecord[];
  /** The crew's own live commands (V2Debrief.commands); absent when none were sent. */
  commands?: { tick: number; agents: { id: string; name: string }[]; preset: string | null; text: string | null }[];
  /** Draft mode: every ban step, both crews' (V2Debrief.draft); absent outside draft mode. */
  draft?: { bans: { team: 'A' | 'B'; step: number; skillId: string | null; name: string | null; timedOut?: true }[] };
}

/**
 * v2 matches: two crews on one shared map. The hash-chained log (actions and accepted messages per
 * tick) is the replay; `log_hash` is its final hash.
 */
export const v2Matches = pgTable(
  'v2_matches',
  {
    id: text('id').primaryKey(),
    mapId: text('map_id').notNull(),
    ranked: boolean('ranked').notNull(),
    /** Practice vs the greedy bot: casual, team B is the system account. */
    practice: boolean('practice').notNull().default(false),
    /** Casual difficulty (engine Difficulty); null for ranked (always Normal). */
    difficulty: text('difficulty'),
    status: matchStatus('status').notNull().default('live'),
    teamAAccountId: text('team_a_account_id')
      .notNull()
      .references(() => accounts.id),
    teamBAccountId: text('team_b_account_id')
      .notNull()
      .references(() => accounts.id),
    crews: jsonb('crews').$type<Record<'A' | 'B', V2CrewRecord[]>>(),
    /** A, B or draw; null while live and for a void match. */
    winner: text('winner'),
    /** goal | time | eliminated, or why it is void (declined, accept_timeout, credits, error, aborted). */
    reason: text('reason'),
    decidedBy: text('decided_by'),
    /** The crew at fault for a void. */
    fault: text('fault'),
    scoreA: integer('score_a'),
    scoreB: integer('score_b'),
    ticks: integer('ticks'),
    eloDeltas: jsonb('elo_deltas').$type<V2EloDeltaRecord[]>(),
    stats: jsonb('stats').$type<Record<'A' | 'B', V2CrewStatsRecord>>(),
    /** Each crew's debrief, as sent with v2_end (a crew may be missing, e.g. for a void match). */
    debriefs: jsonb('debriefs').$type<Partial<Record<'A' | 'B', V2DebriefRecord>>>(),
    log: jsonb('log'),
    logHash: text('log_hash'),
    registryStatus: registryStatus('registry_status').notNull().default('none'),
    registryTx: text('registry_tx'),
    /** The season a ranked result counted towards (stamped by finish). */
    seasonId: text('season_id').references(() => seasons.id),
    createdAt: createdAt(),
    endedAt: ts('ended_at'),
    /** Stamped every few ticks by the instance playing the match; the orphan sweep reads it. */
    heartbeatAt: ts('heartbeat_at'),
  },
  (t) => [
    index('v2_matches_status_idx').on(t.status, t.createdAt),
    index('v2_matches_team_a_idx').on(t.teamAAccountId, t.createdAt),
    index('v2_matches_team_b_idx').on(t.teamBAccountId, t.createdAt),
    /** The per-map ranked leaderboard. */
    index('v2_matches_map_idx').on(t.mapId, t.endedAt),
  ],
);

/**
 * Lines realtime saw delivered in a v2 match (engine `said` events), with who heard them in range
 * (`heard_by`) and who overheard them (`overheard_by`). Lines the engine refused are never stored.
 */
export const matchMessages = pgTable(
  'match_messages',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => v2Matches.id, { onDelete: 'cascade' }),
    tick: integer('tick').notNull(),
    team: text('team').$type<'A' | 'B'>().notNull(),
    agentId: text('agent_id'),
    agentName: text('agent_name'),
    channel: text('channel').$type<'say' | 'team'>().notNull(),
    text: varchar('text', { length: 120 }).notNull(),
    heardBy: jsonb('heard_by').$type<string[]>().notNull().default([]),
    overheardBy: jsonb('overheard_by').$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [
    index('match_messages_match_idx').on(t.matchId, t.tick, t.id),
    check('match_messages_team_ck', sql`${t.team} in ('A', 'B')`),
    check('match_messages_channel_ck', sql`${t.channel} in ('say', 'team')`),
  ],
);

/** One agent's turn in a crew's decision timeline (the debrief's "why did it do that?"). */
export interface V2DecisionRecord {
  /** The tick the action played on. */
  tick: number;
  agentId: string;
  /** What the agent saw, summarised from its own fogged observation. */
  observed: string;
  /** The action as the engine names it ("move E", "verb dam E", "wait"). */
  action: string;
  /** Why it is a wait when it is: the brain missed the deadline, failed or answered nothing legal. */
  reason: 'chosen' | 'timeout' | 'error' | 'illegal';
  /** What the engine made of it: short tags (picked, delivered, blocked, dug, knocked_down, ...). */
  outcome?: string[];
  /** The effect class of a verb that resolved, or `remove_solid` for a dig (skill inference). */
  effect?: string;
  /** The line it said, as delivered (refused lines never appear). */
  said?: string;
  /** Its inner voice; never stored for an agent on a bought or rented skill. */
  thought?: string;
  /** The equipped skill the model said drove the move (id only; skill text never leaves the vault). */
  skill?: { id: string; version: number };
}

/** A crew plan as it stood from `tick` on; `hidden` instead of text when a bought skill shaped it. */
export interface V2PlanRecord {
  tick: number;
  text: string | null;
  why: string | null;
  hidden?: true;
}

/** A key moment on the timeline's scrubber. */
export interface V2MomentRecord {
  tick: number;
  kind: 'hazard_breach' | 'switch' | 'supply_drop' | 'goal';
  /** The crew it happened to (or that caused it). */
  team: 'A' | 'B';
  agentId: string | null;
  text: string;
}

/**
 * Each crew's decision timeline of a v2 match, written by realtime when the match ends: per agent
 * per tick what it saw, the crew plan, the action and the skill that drove it, plus key moments.
 * Read by GET /v2/matches/:id/decisions (players only, their own crew; practice adds the bot's).
 */
export const matchTimelines = pgTable(
  'match_timelines',
  {
    matchId: text('match_id')
      .notNull()
      .references(() => v2Matches.id, { onDelete: 'cascade' }),
    team: text('team').$type<'A' | 'B'>().notNull(),
    /** The brain that played this crew ('model' or 'greedy'; 'haiku' on rows from before the provider became config); greedy plays without skills. */
    brain: text('brain').notNull(),
    plans: jsonb('plans').$type<V2PlanRecord[]>().notNull().default([]),
    decisions: jsonb('decisions').$type<V2DecisionRecord[]>().notNull().default([]),
    moments: jsonb('moments').$type<V2MomentRecord[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.matchId, t.team] }), check('match_timelines_team_ck', sql`${t.team} in ('A', 'B')`)],
);

// ---------- Seasons ----------

/**
 * 14-day seasons, created lazily (SeasonsRepo.ensureCurrent): number n+1 starts at
 * max(previous end, now). `onchain_status` stays `local` until the seasons contract records it.
 */
export const seasons = pgTable(
  'seasons',
  {
    /** `ssn_` + ULID. */
    id: text('id').primaryKey(),
    number: integer('number').notNull(),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    status: seasonStatus('status').notNull().default('open'),
    /** NEAR funded into the pool directly, yoctoNEAR. */
    fundedYocto: numeric('funded_yocto', { precision: 40, scale: 0 }).notNull().default('0'),
    onchainStatus: registryStatus('onchain_status').notNull().default('local'),
    tx: text('tx'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('seasons_number_uq').on(t.number),
    index('seasons_window_idx').on(t.startsAt, t.endsAt),
    check('seasons_window_ck', sql`${t.endsAt} > ${t.startsAt}`),
  ],
);

/** Points per player per season, from ranked v2 results only (win 25, draw 12, loss 5). */
export const seasonStandings = pgTable(
  'season_standings',
  {
    seasonId: text('season_id')
      .notNull()
      .references(() => seasons.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    points: integer('points').notNull().default(0),
    wins: integer('wins').notNull().default(0),
    losses: integer('losses').notNull().default(0),
    draws: integer('draws').notNull().default(0),
    matches: integer('matches').notNull().default(0),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.seasonId, t.accountId] }),
    index('season_standings_points_idx').on(t.seasonId, t.points.desc()),
  ],
);

export type PrizePayoutStatus = 'local' | 'claimable' | 'paid';

/** The locked top 10 of a season and each place's prize (seasonPayouts in @skirm/shared). */
export const prizePayouts = pgTable(
  'prize_payouts',
  {
    seasonId: text('season_id')
      .notNull()
      .references(() => seasons.id),
    rank: integer('rank').notNull(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    bps: integer('bps').notNull(),
    amountYocto: numeric('amount_yocto', { precision: 40, scale: 0 }).notNull(),
    status: text('status').$type<PrizePayoutStatus>().notNull().default('local'),
    tx: text('tx'),
  },
  (t) => [
    primaryKey({ columns: [t.seasonId, t.rank] }),
    index('prize_payouts_account_idx').on(t.accountId),
    check('prize_payouts_status_ck', sql`${t.status} in ('local', 'claimable', 'paid')`),
  ],
);

// ---------- Skill proof ----------

export type ProofJobStatus = 'queued' | 'running' | 'done' | 'needs_model' | 'failed';

/**
 * The hidden benchmark of a minted version (seeded matches plus hijack lines). Offline (greedy
 * brain) it is `needs_model` with no score: the greedy brain never reads skills.
 */
export const skillBenchmarks = pgTable(
  'skill_benchmarks',
  {
    skillId: text('skill_id').notNull(),
    version: integer('version').notNull(),
    status: text('status').$type<ProofJobStatus>().notNull().default('queued'),
    /** Brain kind that played (greedy, model; 'haiku' on older rows). */
    brain: text('brain'),
    seeds: jsonb('seeds'),
    matches: integer('matches').notNull().default(0),
    wins: integer('wins').notNull().default(0),
    losses: integer('losses').notNull().default(0),
    draws: integer('draws').notNull().default(0),
    deliveries: integer('deliveries').notNull().default(0),
    leaks: integer('leaks').notNull().default(0),
    manipulations: integer('manipulations').notNull().default(0),
    score: real('score'),
    results: jsonb('results'),
    /**
     * The on-chain seed record when the seeds were drawn on chain (Zama FHEVM BenchmarkSeeds,
     * @skirm/shared OnchainBenchmark); null for keyed-hash seeds.
     */
    onchain: jsonb('onchain').$type<OnchainBenchmark>(),
    error: text('error'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    primaryKey({ columns: [t.skillId, t.version] }),
    foreignKey({
      columns: [t.skillId, t.version],
      foreignColumns: [skillVersions.skillId, skillVersions.version],
    }),
    check(
      'skill_benchmarks_status_ck',
      sql`${t.status} in ('queued', 'running', 'done', 'needs_model', 'failed')`,
    ),
  ],
);

/** One row per (ranked ended v2 match, skill version a crew carried, team). */
export const matchSkillStats = pgTable(
  'match_skill_stats',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => v2Matches.id, { onDelete: 'cascade' }),
    skillId: text('skill_id').notNull(),
    version: integer('version').notNull(),
    mapId: text('map_id').notNull(),
    team: text('team').$type<'A' | 'B'>().notNull(),
    ranked: boolean('ranked').notNull(),
    outcome: text('outcome').$type<'win' | 'loss' | 'draw'>().notNull(),
    /** The other player's Elo before the match. */
    opponentElo: integer('opponent_elo'),
    /** Skill versions the other crew carried. */
    opponentSkills: jsonb('opponent_skills').$type<{ id: string; version: number }[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('match_skill_stats_uq').on(t.matchId, t.skillId, t.version, t.team),
    index('match_skill_stats_skill_idx').on(t.skillId, t.version, t.mapId),
    check('match_skill_stats_team_ck', sql`${t.team} in ('A', 'B')`),
    check('match_skill_stats_outcome_ck', sql`${t.outcome} in ('win', 'loss', 'draw')`),
  ],
);

/** Try before you buy: a buyer's agent plays a few matches with a version it does not own. */
export const skillTrials = pgTable(
  'skill_trials',
  {
    /** `trl_` + ULID. */
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    skillId: text('skill_id').notNull(),
    version: integer('version').notNull(),
    agentId: text('agent_id').notNull(),
    status: text('status').$type<ProofJobStatus>().notNull().default('queued'),
    results: jsonb('results'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    index('skill_trials_buyer_idx').on(t.accountId, t.skillId, t.version),
    check(
      'skill_trials_status_ck',
      sql`${t.status} in ('queued', 'running', 'done', 'needs_model', 'failed')`,
    ),
  ],
);

export type BenchRunStatus = 'queued' | 'running' | 'done' | 'failed' | 'insufficient_credits';

/**
 * A writer's test-bench run: one headless match of a skill version (a draft they wrote or a
 * minted version they hold) on a chosen map and difficulty against the greedy bot. When the writer
 * edited the prompt for the run, that draft is sealed here like a skill version (never plain text);
 * otherwise the version's own prompt plays. Free on the greedy brain; with a model the run holds
 * and pays one Standard agent's credits on the ledger (hold id `bench-<id>`).
 */
export const skillBenchRuns = pgTable(
  'skill_bench_runs',
  {
    /** `bnr_` + ULID. */
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    skillId: text('skill_id').notNull(),
    version: integer('version').notNull(),
    mapId: text('map_id').notNull(),
    difficulty: text('difficulty').notNull(),
    /** The edited prompt draft, sealed (all null: the version's own prompt played). */
    promptSha256: text('prompt_sha256'),
    ciphertext: bytea('ciphertext'),
    iv: bytea('iv'),
    authTag: bytea('auth_tag'),
    wrappedKey: bytea('wrapped_key'),
    keyId: text('key_id'),
    status: text('status').$type<BenchRunStatus>().notNull().default('queued'),
    /** Brain kind that played the tested agent (greedy, haiku, ...). */
    brain: text('brain'),
    /** Credits the run cost (0 on the greedy brain). */
    credits: integer('credits').notNull().default(0),
    result: jsonb('result'),
    error: text('error'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    index('skill_bench_runs_account_idx').on(t.accountId, t.createdAt),
    foreignKey({
      columns: [t.skillId, t.version],
      foreignColumns: [skillVersions.skillId, skillVersions.version],
    }),
    check(
      'skill_bench_runs_status_ck',
      sql`${t.status} in ('queued', 'running', 'done', 'failed', 'insufficient_credits')`,
    ),
  ],
);

export type DailyAttemptStatus = 'queued' | 'running' | 'done' | 'failed' | 'insufficient_credits';

/** One agent of a daily attempt's crew as it was queued (skills by key; never prompt text). */
export interface DailyCrewRecord {
  agentId: string;
  name: string;
  role: string;
  vision: number;
  comms: number;
  tier: string;
  skills: { id: string; version: number; name: string }[];
}

/**
 * Daily challenge attempts: a player's crew run headless against the greedy bot on the UTC day's
 * challenge (@skirm/engine dailyChallenge(date); seed, map, difficulty and twist are copied here
 * so a row reads on its own). The crew is snapshotted when queued. A finished attempt keeps its
 * points, outcome, ticks and the match log hash: on the greedy brain the same crew on the same day
 * replays to the same hash. Free on greedy; with a model it holds and pays the crew's talk rate on
 * the ledger (hold id `daily-<id>-<attempt>`). Attempts that did not play (failed, short of
 * credits) do not count towards the day's cap.
 */
export const dailyAttempts = pgTable(
  'daily_attempts',
  {
    /** `dly_` + ULID. */
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    /** UTC day, `YYYY-MM-DD`. */
    date: text('date').notNull(),
    seed: text('seed').notNull(),
    mapId: text('map_id').notNull(),
    difficulty: text('difficulty').notNull(),
    twist: text('twist').notNull(),
    crew: jsonb('crew').$type<DailyCrewRecord[]>().notNull(),
    status: text('status').$type<DailyAttemptStatus>().notNull().default('queued'),
    /** Brain kind that played the crew (greedy or model). */
    brain: text('brain'),
    credits: integer('credits').notNull().default(0),
    /** dailyPoints of the finished match (null until done). */
    points: integer('points'),
    outcome: text('outcome'),
    ticks: integer('ticks'),
    logHash: text('log_hash'),
    /** Scores, reason, model calls (no speech text); insufficient_credits: `{ need, have }`. */
    result: jsonb('result'),
    error: text('error'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    index('daily_attempts_account_idx').on(t.accountId, t.date),
    index('daily_attempts_board_idx').on(t.date, t.points),
    check(
      'daily_attempts_status_ck',
      sql`${t.status} in ('queued', 'running', 'done', 'failed', 'insufficient_credits')`,
    ),
  ],
);

// ---------- Cosmetics ----------

/**
 * Premium cosmetics an account owns (item ids from @skirm/shared COSMETICS and EQUIP_COSMETICS).
 * With NEAR_CONTRACT_COSMETICS set, an equippable item is also minted as a NEP-245 token
 * (contracts/cosmetics): `mint_status` null = never minted (credits only), `pending` while the
 * ops call is in flight, then `minted` or `failed`; `minted_to` is the NEAR account it went to.
 */
export const cosmeticsOwned = pgTable(
  'cosmetics_owned',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    itemId: text('item_id').notNull(),
    /** `purchase`, or why it was granted. */
    source: text('source').notNull().default('purchase'),
    mintStatus: text('mint_status'),
    mintTx: text('mint_tx'),
    mintedTo: text('minted_to'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.itemId] }),
    check(
      'cosmetics_owned_mint_status_ck',
      sql`${t.mintStatus} is null or ${t.mintStatus} in ('pending', 'minted', 'failed')`,
    ),
  ],
);

/**
 * The skin, trail and nameplate each agent wears (@skirm/shared EQUIP_COSMETICS), one row per
 * agent and slot. Purely visual: realtime copies them onto match frames as plain ids for the
 * arena to draw; the engine and the match log never see them.
 */
export const agentCosmetics = pgTable(
  'agent_cosmetics',
  {
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id),
    slot: text('slot').notNull(),
    itemId: text('item_id').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.agentId, t.slot] }),
    check('agent_cosmetics_slot_ck', sql`${t.slot} in ('skin', 'trail', 'nameplate')`),
  ],
);

// ---------- Private lobbies and tournaments ----------

/**
 * A single-elimination bracket of 4, 8 or 16 players, made of private lobbies. `prize_pool` paid
 * credits were spent by the creator when it was made; they go to the top finishers when it ends, or
 * back to the creator when it is cancelled before it starts.
 */
export const tournaments = pgTable(
  'tournaments',
  {
    /** `trn_` + ULID. */
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    creatorId: text('creator_id')
      .notNull()
      .references(() => accounts.id),
    size: integer('size').notNull(),
    mapId: text('map_id').notNull(),
    difficulty: text('difficulty').notNull(),
    talk: text('talk').notNull().default('any'),
    crewSize: integer('crew_size').notNull().default(3),
    prizePool: integer('prize_pool').notNull().default(0),
    /**
     * Sealed seeding on Sepolia (packages/fhevm SealedTournament.sol): the bracket comes from an
     * FHE-random seed drawn on chain once the field is full, and entry and prizes are in cSKIRM.
     */
    sealed: boolean('sealed').notNull().default(false),
    /** A sealed tournament's entry fee in whole cSKIRM (paid on chain; 0: free). */
    entryFee: integer('entry_fee').notNull().default(0),
    /** The revealed on-chain seed (uint64, decimal) once the bracket is seeded. */
    chainSeed: text('chain_seed'),
    /** The finalizeSeed transaction that verified the seed's KMS proof. */
    chainSeedTx: text('chain_seed_tx'),
    /** open (taking players) | running | done | cancelled. */
    status: text('status').notNull().default('open'),
    championId: text('champion_id').references(() => accounts.id),
    createdAt: createdAt(),
    startedAt: ts('started_at'),
    endedAt: ts('ended_at'),
  },
  (t) => [
    index('tournaments_status_idx').on(t.status, t.createdAt),
    check('tournaments_status_ck', sql`${t.status} in ('open', 'running', 'done', 'cancelled')`),
    check('tournaments_size_ck', sql`${t.size} in (4, 8, 16)`),
    check('tournaments_talk_ck', sql`${t.talk} in ('any', 'quiet', 'standard', 'open')`),
    check('tournaments_crew_ck', sql`${t.crewSize} between 1 and 3`),
    check('tournaments_pool_ck', sql`${t.prizePool} >= 0`),
    check('tournaments_entry_fee_ck', sql`${t.entryFee} >= 0`),
  ],
);

/** A player in a tournament: seed (by Elo at the start), where they finished and what they won. */
export const tournamentEntries = pgTable(
  'tournament_entries',
  {
    tournamentId: text('tournament_id')
      .notNull()
      .references(() => tournaments.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    /** 1 = best Elo; set when the bracket starts. */
    seed: integer('seed'),
    /** Elo when seeded. */
    elo: integer('elo'),
    /** 1 champion, 2 runner-up, 3 semi-final losers, 5 quarter-final losers, …; null while in. */
    place: integer('place'),
    prize: integer('prize').notNull().default(0),
    /** A sealed tournament's seat: the address that registered on chain (lower case). */
    evmAddress: text('evm_address'),
    /** A sealed tournament's entry arrived in full (from the on-chain reveal); null before / unsealed. */
    paid: boolean('paid'),
    joinedAt: ts('joined_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tournamentId, t.accountId] }),
    index('tournament_entries_account_idx').on(t.accountId),
  ],
);

/**
 * A private casual match between two players: the host shares `code`, a guest joins, both ready
 * a crew on realtime and play through the usual accept and lock-in. Unranked: no Elo, season or
 * registry; credits are held and charged as in any casual match. A friend lobby goes back to `open`
 * after each match (a rematch is one ready away); a tournament lobby is one bracket match
 * (`tournament_id`, `round`, `slot`) and is `done` once it has a winner.
 */
export const lobbies = pgTable(
  'lobbies',
  {
    /** `lby_` + ULID. */
    id: text('id').primaryKey(),
    /** Share code (LOBBY_CODE_ALPHABET). */
    code: text('code').notNull(),
    hostId: text('host_id')
      .notNull()
      .references(() => accounts.id),
    guestId: text('guest_id').references(() => accounts.id),
    mapId: text('map_id').notNull(),
    difficulty: text('difficulty').notNull(),
    /** LobbyTalkRule: any, or every agent on quiet, standard or open. */
    talk: text('talk').notNull().default('any'),
    /** Most agents a crew may field (also capped by the map). */
    crewSize: integer('crew_size').notNull().default(3),
    /** open | playing | done | cancelled. */
    status: text('status').notNull().default('open'),
    /** The match being played, or the last one. */
    matchId: text('match_id'),
    /** The last match's winner (null for a draw or a void). */
    winnerId: text('winner_id').references(() => accounts.id),
    tournamentId: text('tournament_id').references(() => tournaments.id),
    round: integer('round'),
    slot: integer('slot'),
    /** When each player last readied a crew on realtime (cleared when they step back). */
    hostReadyAt: ts('host_ready_at'),
    guestReadyAt: ts('guest_ready_at'),
    /** When the lobby last opened for a match (made, or back after a match that has to be replayed). */
    openedAt: ts('opened_at').notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('lobbies_code_uq').on(t.code),
    uniqueIndex('lobbies_bracket_uq').on(t.tournamentId, t.round, t.slot),
    index('lobbies_host_idx').on(t.hostId, t.createdAt),
    index('lobbies_guest_idx').on(t.guestId, t.createdAt),
    index('lobbies_match_idx').on(t.matchId),
    index('lobbies_status_idx').on(t.status, t.updatedAt),
    check('lobbies_status_ck', sql`${t.status} in ('open', 'playing', 'done', 'cancelled')`),
    check('lobbies_talk_ck', sql`${t.talk} in ('any', 'quiet', 'standard', 'open')`),
    check('lobbies_crew_ck', sql`${t.crewSize} between 1 and 3`),
    check('lobbies_players_ck', sql`${t.guestId} is null or ${t.guestId} <> ${t.hostId}`),
  ],
);
// ---------- Replay shares ----------

/**
 * A public link to an ended match's replay, made by one of its players (opt-in). The link plays the
 * whole-board (watch) frames only, so no crew plan, inner voice or live command is ever shown; an
 * optional clip (`start_tick`..`end_tick`) narrows it to a moment. Revoking ends the link.
 */
export const replayShares = pgTable(
  'replay_shares',
  {
    /** The public token: `rps_` + 16 random base64url characters (unguessable, never a ULID). */
    id: text('id').primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => v2Matches.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    startTick: integer('start_tick'),
    endTick: integer('end_tick'),
    createdAt: createdAt(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [
    index('replay_shares_match_idx').on(t.matchId, t.accountId),
    check(
      'replay_shares_clip_ck',
      sql`(${t.startTick} is null and ${t.endTick} is null) or (${t.startTick} >= 0 and ${t.endTick} > ${t.startTick})`,
    ),
  ],
);

/** A highlight as cached (engine ReplayHighlight plus its caster line). */
export interface ReplayHighlightRecord {
  id: string;
  kind: 'goal' | 'switch_flood' | 'drop_fight' | 'lead_change';
  tick: number;
  start: number;
  end: number;
  team: 'A' | 'B' | null;
  title: string;
  facts: string;
  weight: number;
  score: Record<'A' | 'B', number>;
  line: string;
}

/**
 * The highlights of an ended match with their caster lines, worked out once from its stored frames
 * and kept here, so the caster is called at most once per match and the highlights outlive the
 * frames. `cost_usd` is platform model spend; no player is charged for it.
 */
export const replayCasts = pgTable('replay_casts', {
  matchId: text('match_id')
    .primaryKey()
    .references(() => v2Matches.id, { onDelete: 'cascade' }),
  highlights: jsonb('highlights').$type<ReplayHighlightRecord[]>().notNull(),
  /** model | template */
  caster: text('caster').$type<'model' | 'template'>().notNull(),
  model: text('model'),
  costUsd: real('cost_usd').notNull().default(0),
  createdAt: createdAt(),
});

// ---------- Onboarding ----------

/**
 * How far a player got with onboarding (@skirm/shared TUTORIAL_STEPS, FIRST_STEPS). No row: a new
 * player who has seen nothing. `tutorial_step` is the number of tips seen and only grows; the rest
 * of the checklist is read from the player's own matches, skills and agents.
 */
export const onboardingProgress = pgTable('onboarding_progress', {
  accountId: text('account_id')
    .primaryKey()
    .references(() => accounts.id),
  tutorialStep: integer('tutorial_step').notNull().default(0),
  tutorialCompletedAt: ts('tutorial_completed_at'),
  tutorialSkippedAt: ts('tutorial_skipped_at'),
  checklistDismissedAt: ts('checklist_dismissed_at'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

// ---------- Ranked ----------

/**
 * Elo lost to inactivity (the worker's `ranked` decay job, @skirm/shared decayedElo): one row per
 * step, so the next step waits `DEFAULTS.ranked.decay.days` from the later of this and the player's
 * last ranked result.
 */
export const eloDecays = pgTable(
  'elo_decays',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    eloBefore: integer('elo_before').notNull(),
    eloAfter: integer('elo_after').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('elo_decays_account_idx').on(t.accountId, t.createdAt),
    check('elo_decays_lower_ck', sql`${t.eloAfter} < ${t.eloBefore}`),
  ],
);

// ---------- External agents (bring your own agent) ----------

/**
 * A player's own program registered to play one of their agents in casual and practice matches
 * (docs/external-agents.md). `webhook_url` set: realtime POSTs each tick's turn to it, HMAC-signed
 * with the secret; unset: the program pulls turns from the api (`/agent/v1/*`) with its token. The
 * secret is sealed like a skill prompt (the vault's AES-256-GCM envelope) because realtime needs it
 * back to sign; `secret_sha256` (sha256 of `secret + "\n"`, the vault's AAD hash) checks a token.
 */
export const externalAgents = pgTable(
  'external_agents',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    /** The agent it plays; null while unbound. One external agent per agent. */
    agentId: text('agent_id').references(() => agents.id),
    name: text('name').notNull(),
    webhookUrl: text('webhook_url'),
    secretSha256: text('secret_sha256').notNull(),
    secretCiphertext: bytea('secret_ciphertext').notNull(),
    secretIv: bytea('secret_iv').notNull(),
    secretAuthTag: bytea('secret_auth_tag').notNull(),
    secretWrappedKey: bytea('secret_wrapped_key').notNull(),
    secretKeyId: text('secret_key_id').notNull(),
    /** Ticks it was asked and ticks it missed (timeout, error or an invalid reply: greedy played). */
    calls: integer('calls').notNull().default(0),
    misses: integer('misses').notNull().default(0),
    lastError: text('last_error'),
    lastSeenAt: ts('last_seen_at'),
    rotatedAt: ts('rotated_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('external_agents_account_idx').on(t.accountId),
    uniqueIndex('external_agents_agent_uq').on(t.agentId),
    check('external_agents_name_ck', sql`char_length(${t.name}) between 1 and 40`),
  ],
);

// ---------- Quests and achievements ----------

/**
 * Quest rewards claimed (@skirm/shared quests). One row per account, quest and window: the window
 * key is the UTC day (daily) or the Monday the week starts on (weekly). `credited` is what the
 * claim actually refilled into the free allowance (never more than `reward_credits`).
 */
export const questClaims = pgTable(
  'quest_claims',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    questId: text('quest_id').notNull(),
    period: text('period').$type<'daily' | 'weekly'>().notNull(),
    periodKey: text('period_key').notNull(),
    rewardCredits: integer('reward_credits').notNull(),
    credited: integer('credited').notNull(),
    claimedAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.questId, t.periodKey] }),
    check('quest_claims_period_ck', sql`${t.period} in ('daily', 'weekly')`),
  ],
);

/**
 * Achievements an account has unlocked (first seen met), and its soulbound badge on the `badges`
 * contract: `badge_status` none → pending → minted | local (no signer) | failed.
 */
export const achievementsUnlocked = pgTable(
  'achievements_unlocked',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    achievementId: text('achievement_id').notNull(),
    unlockedAt: createdAt(),
    badgeStatus: text('badge_status')
      .$type<'none' | 'pending' | 'minted' | 'local' | 'failed'>()
      .notNull()
      .default('none'),
    badgeTokenId: text('badge_token_id'),
    badgeTx: text('badge_tx'),
    /** The NEAR account the badge was minted to. */
    badgeOwner: text('badge_owner'),
    badgeAt: ts('badge_at'),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.achievementId] }),
    check(
      'achievements_badge_status_ck',
      sql`${t.badgeStatus} in ('none', 'pending', 'minted', 'local', 'failed')`,
    ),
  ],
);

// ---------- Campaign ----------

/**
 * A player's campaign progress, one row per mission played (@skirm/shared CAMPAIGN_CHAPTERS):
 * every result against the bot counts an attempt; the first that meets the objective sets
 * `cleared_at` for good. Written by realtime when a campaign match settles.
 */
export const campaignProgress = pgTable(
  'campaign_progress',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    missionId: text('mission_id').notNull(),
    attempts: integer('attempts').notNull().default(0),
    clearedAt: ts('cleared_at'),
    /** Fewest ticks of a clearing win. */
    bestTicks: integer('best_ticks'),
    lastMatchId: text('last_match_id'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.missionId] })],
);

/**
 * A chapter's rewards, granted once per account (the primary key makes a repeat a no-op): the
 * starter skill (an account-bound skill_ownership row) and any cosmetic, in the same transaction.
 */
export const campaignRewards = pgTable(
  'campaign_rewards',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    chapterId: text('chapter_id').notNull(),
    skillId: text('skill_id').notNull(),
    cosmeticId: text('cosmetic_id'),
    grantedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.chapterId] })],
);

export type PuzzleRunStatus = 'queued' | 'running' | 'done' | 'failed' | 'insufficient_credits';

/**
 * One puzzle run (@skirm/engine/v2 PUZZLES): the player's crew on a puzzle board, played headless
 * on the worker (`benchmarks` job `{ kind: 'puzzle' }`). `crew` is the `[{ agentId, tier }]` asked
 * for; `result` is what the worker stored (ticks, score, medal, log hash, key events).
 */
export const puzzleRuns = pgTable(
  'puzzle_runs',
  {
    /** `pzr_` + ULID. */
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    puzzleId: text('puzzle_id').notNull(),
    crew: jsonb('crew').$type<{ agentId: string; tier: 'quiet' | 'standard' | 'open' }[]>().notNull(),
    status: text('status').$type<PuzzleRunStatus>().notNull().default('queued'),
    /** Brain kind that played the crew (greedy, model). */
    brain: text('brain'),
    /** Credits the run cost (0 on the greedy brain). */
    credits: integer('credits').notNull().default(0),
    result: jsonb('result'),
    error: text('error'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    index('puzzle_runs_account_idx').on(t.accountId, t.createdAt),
    check(
      'puzzle_runs_status_ck',
      sql`${t.status} in ('queued', 'running', 'done', 'failed', 'insufficient_credits')`,
    ),
  ],
);

/**
 * A player's best solve of each puzzle (lowest score, then earliest): one row per account and
 * puzzle, with the run and log hash that set it. The per-puzzle leaderboard reads this table.
 */
export const puzzleBests = pgTable(
  'puzzle_bests',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    puzzleId: text('puzzle_id').notNull(),
    /** Lower is better (ticks; a hold-out adds knock-downs and takes off deliveries). */
    score: integer('score').notNull(),
    ticks: integer('ticks').notNull(),
    /** gold | silver | bronze, or null above the bronze threshold. */
    medal: text('medal'),
    runId: text('run_id').notNull(),
    logHash: text('log_hash').notNull(),
    brain: text('brain').notNull(),
    /** Solved runs so far (every solve counts, best or not). */
    solves: integer('solves').notNull().default(1),
    achievedAt: ts('achieved_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.puzzleId] }),
    index('puzzle_bests_board_idx').on(t.puzzleId, t.score, t.achievedAt),
  ],
);

// ---------- Community maps ----------

/**
 * Community maps: v2 maps players draw in the web map editor (`map` is the skirm.map/v2 JSON). A
 * draft is the author's alone and may be anything the editor saves; publishing (API: validated
 * with validateCommunityMap and a greedy balance check) makes it public and fixes it for good, so
 * matches and replays played on it stay true. Published maps play in practice and casual, never
 * ranked. `plays` counts matches started on it; `likes` mirrors community_map_likes.
 */
export const communityMaps = pgTable(
  'community_maps',
  {
    /** `cmp_` + ULID; also the map's `id` once published. */
    id: text('id').primaryKey(),
    authorId: text('author_id')
      .notNull()
      .references(() => accounts.id),
    name: text('name').notNull(),
    /** The official map whose look (palette, walls) the board borrows. */
    theme: text('theme').notNull(),
    map: jsonb('map').notNull(),
    status: text('status').notNull().default('draft'),
    plays: integer('plays').notNull().default(0),
    likes: integer('likes').notNull().default(0),
    /** The balance check that let it publish (BalanceReport). */
    balance: jsonb('balance'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    publishedAt: ts('published_at'),
  },
  (t) => [
    index('community_maps_author_idx').on(t.authorId),
    index('community_maps_published_idx').on(t.status, t.publishedAt),
    uniqueIndex('community_maps_name_uq').on(sql`lower(${t.name})`).where(sql`${t.status} = 'published'`),
    check('community_maps_status_ck', sql`${t.status} in ('draft', 'published')`),
  ],
);

/** One like per player per community map. */
export const communityMapLikes = pgTable(
  'community_map_likes',
  {
    mapId: text('map_id')
      .notNull()
      .references(() => communityMaps.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.mapId, t.accountId] })],
);

// ---------- Writer backing ----------

/**
 * A writer's backing round (contracts/backing): backers stake up front and get `share_bps` of the
 * royalties routed to the round until they together received `cap_multiple_bps / 10^4` × the raise.
 * `skill_id` null: every skill of the writer. `mode` is where the money moves: `near` (the
 * backing contract; `chain_round_id` is its round id and the columns mirror its events) or
 * `credits` (keyless local stack: stakes and payouts in paid credits, royalties from mirrored
 * sales). Amounts are yoctoNEAR; credits convert at CREDITS_PER_NEAR.
 */
export const backingRounds = pgTable(
  'backing_rounds',
  {
    /** `brd_` + ULID. */
    id: text('id').primaryKey(),
    writerId: text('writer_id')
      .notNull()
      .references(() => accounts.id),
    skillId: text('skill_id').references(() => skills.id),
    shareBps: integer('share_bps').notNull(),
    capMultipleBps: integer('cap_multiple_bps').notNull(),
    maxRaiseYocto: numeric('max_raise_yocto', { precision: 40, scale: 0 }).notNull(),
    raisedYocto: numeric('raised_yocto', { precision: 40, scale: 0 }).notNull().default('0'),
    backers: integer('backers').notNull().default(0),
    status: text('status').notNull().default('open'),
    mode: text('mode').notNull(),
    chainRoundId: text('chain_round_id'),
    royaltiesInYocto: numeric('royalties_in_yocto', { precision: 40, scale: 0 }).notNull().default('0'),
    backersEarnedYocto: numeric('backers_earned_yocto', { precision: 40, scale: 0 }).notNull().default('0'),
    createdAt: createdAt(),
    closedAt: ts('closed_at'),
  },
  (t) => [
    index('backing_rounds_writer_idx').on(t.writerId, t.createdAt),
    index('backing_rounds_status_idx').on(t.status, t.createdAt),
    uniqueIndex('backing_rounds_chain_uq').on(t.chainRoundId).where(sql`${t.chainRoundId} is not null`),
    check('backing_rounds_status_ck', sql`${t.status} in ('open', 'closed', 'cancelled')`),
    check('backing_rounds_mode_ck', sql`${t.mode} in ('credits', 'near')`),
    check('backing_rounds_share_ck', sql`${t.shareBps} between 1 and 5000`),
    check('backing_rounds_cap_ck', sql`${t.capMultipleBps} between 10000 and 100000`),
  ],
);

/** One backer's stake in a round and what they have pulled so far. */
export const backings = pgTable(
  'backings',
  {
    /** `bkg_` + ULID. */
    id: text('id').primaryKey(),
    roundId: text('round_id')
      .notNull()
      .references(() => backingRounds.id),
    backerId: text('backer_id')
      .notNull()
      .references(() => accounts.id),
    stakeYocto: numeric('stake_yocto', { precision: 40, scale: 0 }).notNull(),
    claimedYocto: numeric('claimed_yocto', { precision: 40, scale: 0 }).notNull().default('0'),
    refunded: boolean('refunded').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('backings_round_backer_uq').on(t.roundId, t.backerId),
    index('backings_backer_idx').on(t.backerId),
  ],
);

/**
 * Royalty income routed to a round: one row per mirrored sale (`credits` mode) or per
 * `royalty_distributed` event (`near` mode, keyed by its tx hash).
 */
export const backingPayouts = pgTable(
  'backing_payouts',
  {
    /** `bpo_` + ULID. */
    id: text('id').primaryKey(),
    roundId: text('round_id')
      .notNull()
      .references(() => backingRounds.id),
    saleId: text('sale_id'),
    txHash: text('tx_hash'),
    royaltyYocto: numeric('royalty_yocto', { precision: 40, scale: 0 }).notNull(),
    toBackersYocto: numeric('to_backers_yocto', { precision: 40, scale: 0 }).notNull(),
    toWriterYocto: numeric('to_writer_yocto', { precision: 40, scale: 0 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('backing_payouts_round_idx').on(t.roundId, t.createdAt),
    uniqueIndex('backing_payouts_sale_uq').on(t.roundId, t.saleId).where(sql`${t.saleId} is not null`),
    uniqueIndex('backing_payouts_tx_uq').on(t.txHash).where(sql`${t.txHash} is not null`),
  ],
);

// ---------- Gasless onboarding ----------

/**
 * Meta-transactions (NEP-366) the api relayed for a player, paid by skirm's relayer account
 * (docs/legacy-near/gasless.md). One row per SignedDelegate (`delegate_hash`, sha256 hex, is unique, so the
 * same delegate is never relayed twice). A row counts towards the player's free quota while it is
 * `pending` or `sent`; `failed` means the relayer's transaction never reached the chain, so the
 * slot is given back. The quota counts the skirm account and the NEAR account alike, so
 * relinking the NEAR account to a new skirm account does not reset it.
 */
export const relayedTxs = pgTable(
  'relayed_txs',
  {
    /** `rly_` + ULID. */
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    nearAccountId: text('near_account_id').notNull(),
    receiverId: text('receiver_id').notNull(),
    /** The delegate's method names, comma-separated. */
    methods: text('methods').notNull(),
    delegateHash: text('delegate_hash').notNull(),
    status: text('status').notNull().default('pending'),
    txHash: text('tx_hash'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('relayed_txs_delegate_uq').on(t.delegateHash),
    index('relayed_txs_account_idx').on(t.accountId),
    index('relayed_txs_near_idx').on(t.nearAccountId),
    check('relayed_txs_status_ck', sql`${t.status} in ('pending', 'sent', 'failed')`),
  ],
);
