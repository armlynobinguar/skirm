// Gas-sponsored first transactions (EIP-7702). NOT LIVE: the delegate contract
// (packages/fhevm SkirmSponsoredDelegate) is not deployed, and mainstream browser wallets do not let
// a site ask for a 7702 authorization (see docs/gas-sponsorship.md). This is the server half, ready
// for when both change.
//
// How a sponsored call works: the player's EOA delegates to SkirmSponsoredDelegate (a signed 7702
// authorization, once) and signs an EIP-712 SponsoredCall for the exact game call. The sponsor sends a
// transaction to the player's own address calling execute(target, data, deadline, signature), paying
// the gas. The game contract sees the player as msg.sender, so FHEVM input proofs (bound to contract +
// user), ACL grants and cSKIRM operator approvals all keep working with the deployed contracts.
//
// The sponsor pays real ETH, so it never relays an arbitrary call. Every request must pass, in order:
// an allowlist of skirm contracts and player-facing functions (cSKIRM setOperator only for skirm's own
// game contracts), a deadline window, the account's delegation state, the authorization (our delegate,
// this chain, the account's current nonce, signed by the account), the call signature (signed by the
// account for its current delegate nonce), a daily limit per account and per address plus a daily
// budget for the whole sponsor, a fee cap and a gas cap checked against eth_estimateGas.
//
// Gated: off unless ZAMA_ENABLED, ZAMA_SPONSOR_KEY (the paying account) and
// ZAMA_SPONSOR_DELEGATE_ADDRESS (the deployed delegate) are all set. The key is never logged.
import { sepolia, type ContractName } from '@skirm/fhevm/generated';
import {
  Interface,
  JsonRpcProvider,
  Signature,
  TypedDataEncoder,
  Wallet,
  getAddress,
  recoverAddress,
  verifyAuthorization,
  type Authorization,
  type TransactionRequest,
} from 'ethers';
import { OperatorQueue, operatorQueue } from './operator-queue';
import { zamaServerConfig } from './sealed-match';

// ---- The delegate's on-chain interface (packages/fhevm/contracts/SkirmSponsoredDelegate.sol) ----

/** EIP-712 domain name and version of SkirmSponsoredDelegate (verifyingContract is the player's EOA). */
export const SPONSOR_DOMAIN = { name: 'SkirmSponsoredDelegate', version: '1' } as const;
/** The typed data a player signs for one sponsored call. */
export const SPONSORED_CALL_TYPES = {
  SponsoredCall: [
    { name: 'target', type: 'address' },
    { name: 'data', type: 'bytes' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};
/** ERC-7201 slot of the delegate's nonce, read with eth_getStorageAt (works before delegation too). */
export const SPONSOR_NONCE_SLOT = '0x92a31a81014b7e6d12e2a4eb0669359384ec69339ad1c76dec317031b574f300';
export const DELEGATE_IFACE = new Interface(['function execute(address target, bytes data, uint256 deadline, bytes signature) returns (bytes)']);
/** EIP-7702 delegation designator prefix: a delegated EOA's code is 0xef0100 ++ delegate address. */
export const DELEGATION_PREFIX = '0xef0100';

// ---- Config ----

export interface SponsorLimits {
  /** Sponsored transactions per account per UTC day (and, separately, per address). */
  perDay: number;
  /** Sponsored transactions per UTC day for the whole sponsor (protects its balance). */
  dailyBudget: number;
  /** Highest gas limit the sponsor signs for one transaction. */
  maxGas: bigint;
  /** Highest maxFeePerGas the sponsor pays, in wei. */
  maxFeePerGas: bigint;
  /** How far in the future a call's deadline may be, in seconds. */
  maxDeadlineSec: number;
}

export interface SponsorConfig {
  rpcUrl: string;
  chainId: number;
  /** The deployed SkirmSponsoredDelegate (checksummed). */
  delegate: string;
  limits: SponsorLimits;
}

export const DEFAULT_SPONSOR_LIMITS: SponsorLimits = {
  perDay: 5,
  dailyBudget: 500,
  maxGas: 3_000_000n,
  maxFeePerGas: 30_000_000_000n, // 30 gwei; Sepolia usually runs far below
  maxDeadlineSec: 600,
};

/** Priority fee the sponsor offers (0.1 gwei). */
export const SPONSOR_TIP_WEI = 100_000_000n;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
/** A 32-byte hex private key, 0x optional. */
export const SPONSOR_KEY_RE = /^(0x)?[0-9a-fA-F]{64}$/;

function positiveInt(raw: string | undefined, fallback: number, max: number): number {
  const n = Number(raw?.trim());
  return Number.isInteger(n) && n > 0 && n <= max ? n : fallback;
}

/**
 * The sponsor's settings, or null with the reason it is off. Env: ZAMA_ENABLED, ZAMA_SPONSOR_KEY,
 * ZAMA_SPONSOR_DELEGATE_ADDRESS, SEPOLIA_RPC_URL, and optional ZAMA_SPONSOR_DAILY_TX (5),
 * ZAMA_SPONSOR_DAILY_BUDGET (500), ZAMA_SPONSOR_MAX_GAS (3000000), ZAMA_SPONSOR_MAX_FEE_GWEI (30).
 */
export function sponsorConfig(
  env: Record<string, string | undefined> = process.env,
): { config: SponsorConfig; key: string } | { config: null; reason: string } {
  const zama = zamaServerConfig(env);
  if (!zama.enabled) return { config: null, reason: 'ZAMA_ENABLED is off' };
  const key = env.ZAMA_SPONSOR_KEY?.trim();
  if (!key) return { config: null, reason: 'ZAMA_SPONSOR_KEY is not set' };
  if (!SPONSOR_KEY_RE.test(key)) return { config: null, reason: 'ZAMA_SPONSOR_KEY is not a 32-byte hex key' };
  const delegate = env.ZAMA_SPONSOR_DELEGATE_ADDRESS?.trim();
  if (!delegate || !ADDRESS_RE.test(delegate)) return { config: null, reason: 'ZAMA_SPONSOR_DELEGATE_ADDRESS is not set (the delegate is not deployed)' };
  const gwei = Number(env.ZAMA_SPONSOR_MAX_FEE_GWEI?.trim());
  return {
    key: key.startsWith('0x') ? key : `0x${key}`,
    config: {
      rpcUrl: zama.rpcUrl,
      chainId: sepolia.chainId,
      delegate: getAddress(delegate),
      limits: {
        perDay: positiveInt(env.ZAMA_SPONSOR_DAILY_TX, DEFAULT_SPONSOR_LIMITS.perDay, 100),
        dailyBudget: positiveInt(env.ZAMA_SPONSOR_DAILY_BUDGET, DEFAULT_SPONSOR_LIMITS.dailyBudget, 100_000),
        maxGas: BigInt(positiveInt(env.ZAMA_SPONSOR_MAX_GAS, Number(DEFAULT_SPONSOR_LIMITS.maxGas), 16_000_000)),
        maxFeePerGas: gwei > 0 && gwei <= 1000 ? BigInt(Math.round(gwei * 1e9)) : DEFAULT_SPONSOR_LIMITS.maxFeePerGas,
        maxDeadlineSec: DEFAULT_SPONSOR_LIMITS.maxDeadlineSec,
      },
    },
  };
}

// ---- Allowlist ----

export class SponsorError extends Error {
  constructor(
    readonly code:
      | 'target_not_allowed'
      | 'function_not_allowed'
      | 'bad_calldata'
      | 'operator_not_allowed'
      | 'bad_deadline'
      | 'account_not_supported'
      | 'authorization_required'
      | 'bad_authorization'
      | 'bad_signature'
      | 'rate_limited'
      | 'budget_exhausted'
      | 'gas_price_too_high'
      | 'gas_cap'
      | 'call_reverts',
    message: string,
  ) {
    super(message);
    this.name = 'SponsorError';
  }
}

/** One allowed function of one contract: its signature and an optional argument check. */
interface AllowedFn {
  signature: string;
  check?: (args: readonly unknown[]) => void;
}

/**
 * Player-facing calls of the deployed skirm contracts that a new player makes first: claim credits,
 * approve a game contract, seal, play and reveal. Owner and operator functions, refunds and token
 * transfers to arbitrary addresses are left out on purpose.
 */
const PLAYER_CALLS: Partial<Record<ContractName, string[]>> = {
  ConfidentialSkirmCredits: ['claimFaucet()', 'setOperator(address,uint48)'],
  SkirmMatch: [
    'createMatch(bytes32,address,address,uint64,uint64)',
    'submitLoadout(bytes32,uint8,bytes32[3],bytes32[3],bytes32[3],bytes32,bytes)',
    'reveal(bytes32)',
    'finalizeReveal(bytes32,bytes,bytes)',
    'revealDrop(bytes32,uint8)',
    'finalizeDrop(bytes32,uint8,bytes,bytes)',
    'forfeit(bytes32)',
  ],
  FogSkirm: [
    'createGame(address,uint64,bytes32,bytes32,bytes)',
    'joinGame(uint256,bytes32,bytes32,bytes)',
    'submitMove(uint256,bytes32,bytes)',
    'finalizeRound(uint256,bytes,bytes)',
    'finalizeGameReveal(uint256,bytes,bytes)',
  ],
  SkillAuction: ['bid(uint256,bytes32,bytes)'],
  MatchPredictions: ['predict(bytes32,bytes32,bytes32,bytes)', 'claim(bytes32)'],
  PrivateLadder: ['register()'],
};

/** Game contracts a player may make a cSKIRM operator (they pull stakes, bids and predictions). */
const OPERATOR_CONTRACTS: ContractName[] = ['SkirmMatch', 'SkillAuction', 'MatchPredictions'];

export interface AllowedCall {
  contract: ContractName;
  fn: string;
}

export class SponsorAllowlist {
  private readonly byTarget = new Map<string, { contract: ContractName; iface: Interface; fns: Map<string, AllowedFn> }>();

  constructor(contracts: Record<ContractName, string | null> = sepolia.contracts) {
    const operators = new Set(OPERATOR_CONTRACTS.map((c) => contracts[c]?.toLowerCase()).filter((a): a is string => !!a));
    for (const [name, sigs] of Object.entries(PLAYER_CALLS) as [ContractName, string[]][]) {
      const address = contracts[name];
      if (!address) continue;
      const iface = new Interface(sigs.map((s) => `function ${s}`));
      const fns = new Map<string, AllowedFn>();
      for (const sig of sigs) {
        const fn = iface.getFunction(sig)!;
        const entry: AllowedFn = { signature: sig };
        if (name === 'ConfidentialSkirmCredits' && fn.name === 'setOperator') {
          entry.check = (args) => {
            if (!operators.has(String(args[0]).toLowerCase()))
              throw new SponsorError('operator_not_allowed', 'only skirm game contracts can be approved as operators');
          };
        }
        fns.set(fn.selector, entry);
      }
      this.byTarget.set(address.toLowerCase(), { contract: name, iface, fns });
    }
  }

  /** Throws a SponsorError unless `data` is an allowed call of an allowed skirm contract. */
  check(target: string, data: string): AllowedCall {
    const entry = this.byTarget.get(target.toLowerCase());
    if (!entry) throw new SponsorError('target_not_allowed', 'the sponsor only pays for calls to skirm contracts');
    if (!/^0x([0-9a-fA-F]{2}){4,}$/.test(data)) throw new SponsorError('bad_calldata', 'calldata must be hex with a selector');
    const allowed = entry.fns.get(data.slice(0, 10).toLowerCase());
    if (!allowed) throw new SponsorError('function_not_allowed', `this ${entry.contract} function is not sponsored`);
    let args: readonly unknown[];
    try {
      args = entry.iface.decodeFunctionData(allowed.signature, data);
    } catch {
      throw new SponsorError('bad_calldata', 'calldata does not decode for this function');
    }
    // Re-encoding must give the same bytes: no trailing junk riding on an allowed call.
    if (entry.iface.encodeFunctionData(allowed.signature, args).toLowerCase() !== data.toLowerCase())
      throw new SponsorError('bad_calldata', 'calldata is not canonically encoded');
    allowed.check?.(args);
    return { contract: entry.contract, fn: allowed.signature };
  }

  /** What is sponsored, for the status route. */
  list(): { contract: ContractName; address: string; functions: string[] }[] {
    return [...this.byTarget.entries()].map(([address, e]) => ({
      contract: e.contract,
      address,
      functions: [...e.fns.values()].map((f) => f.signature),
    }));
  }
}

// ---- Rate limits ----

/** UTC day key, e.g. 2026-12-01. */
function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export interface SponsorReservation {
  day: string;
  keys: string[];
}

/**
 * Per-day counters: per account, per address and for the whole sponsor. A slot is reserved before the
 * chain checks and released if the request fails before anything is sent, so two requests at once
 * can not both take the last slot. In memory: one API process (see docs/gas-sponsorship.md).
 */
export class SponsorLimiter {
  private day = '';
  private readonly counts = new Map<string, number>();

  constructor(
    private readonly perDay: number,
    private readonly dailyBudget: number,
    private readonly now: () => number = Date.now,
  ) {}

  private roll(): string {
    const today = dayOf(this.now());
    if (today !== this.day) {
      this.day = today;
      this.counts.clear();
    }
    return today;
  }

  remaining(accountId: string, address: string): number {
    this.roll();
    const used = Math.max(this.counts.get(`acct:${accountId}`) ?? 0, this.counts.get(`addr:${address.toLowerCase()}`) ?? 0);
    const budgetLeft = this.dailyBudget - (this.counts.get('all') ?? 0);
    return Math.max(0, Math.min(this.perDay - used, budgetLeft));
  }

  reserve(accountId: string, address: string): SponsorReservation {
    const day = this.roll();
    const keys = [`acct:${accountId}`, `addr:${address.toLowerCase()}`];
    for (const k of keys) {
      if ((this.counts.get(k) ?? 0) >= this.perDay)
        throw new SponsorError('rate_limited', `sponsored transactions are limited to ${this.perDay} a day`);
    }
    if ((this.counts.get('all') ?? 0) >= this.dailyBudget)
      throw new SponsorError('budget_exhausted', 'the sponsor has used its budget for today');
    for (const k of [...keys, 'all']) this.counts.set(k, (this.counts.get(k) ?? 0) + 1);
    return { day, keys };
  }

  release(r: SponsorReservation): void {
    if (r.day !== this.day) return;
    for (const k of [...r.keys, 'all']) this.counts.set(k, Math.max(0, (this.counts.get(k) ?? 0) - 1));
  }
}

// ---- Relay ----

/** A 7702 authorization on the wire (decimal or 0x strings for the numbers). */
export interface WireAuthorization {
  address: string;
  chainId: string;
  nonce: string;
  r: string;
  s: string;
  yParity: 0 | 1;
}

export interface SponsorRequest {
  /** The skirm account asking (rate limited). */
  accountId: string;
  /** The account's linked EVM address: the EOA that signs and becomes msg.sender. */
  address: string;
  target: string;
  data: string;
  /** Unix seconds. */
  deadline: number;
  /** EIP-712 SponsoredCall signature by `address`. */
  signature: string;
  /** Required while the EOA is not yet delegated to our delegate. */
  authorization?: WireAuthorization;
}

/** The chain as the sponsor sees it (an interface, so tests fake it). */
export interface SponsorChain {
  sponsorAddress: string;
  getCode(address: string): Promise<string>;
  getTransactionCount(address: string): Promise<number>;
  getStorageAt(address: string, slot: string): Promise<string>;
  maxFeePerGas(): Promise<bigint>;
  estimateGas(tx: TransactionRequest): Promise<bigint>;
  send(tx: TransactionRequest): Promise<{ hash: string }>;
}

export interface SponsorStatus {
  enabled: true;
  delegate: string;
  chainId: number;
  /** Whether the address is already delegated to our delegate (no authorization needed then). */
  delegated: boolean;
  remaining: number;
  limits: { perDay: number; maxGas: string };
  allow: ReturnType<SponsorAllowlist['list']>;
}

interface SponsorLog {
  info(msg: string): void;
  warn(msg: string): void;
}

export class GasSponsor {
  constructor(
    private readonly cfg: SponsorConfig,
    private readonly chain: SponsorChain,
    private readonly allowlist = new SponsorAllowlist(),
    private readonly limiter = new SponsorLimiter(cfg.limits.perDay, cfg.limits.dailyBudget),
    private readonly queue = new OperatorQueue(),
    private readonly log: SponsorLog = console,
    private readonly nowSec: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  get delegate(): string {
    return this.cfg.delegate;
  }

  private async delegationOf(address: string): Promise<'delegated' | 'plain' | 'other'> {
    const code = (await this.chain.getCode(address)).toLowerCase();
    if (code === '0x' || code === '') return 'plain';
    if (code === `${DELEGATION_PREFIX}${this.cfg.delegate.slice(2).toLowerCase()}`) return 'delegated';
    return 'other';
  }

  async status(accountId: string, address: string): Promise<SponsorStatus> {
    return {
      enabled: true,
      delegate: this.cfg.delegate,
      chainId: this.cfg.chainId,
      delegated: (await this.delegationOf(address)) === 'delegated',
      remaining: this.limiter.remaining(accountId, address),
      limits: { perDay: this.cfg.limits.perDay, maxGas: this.cfg.limits.maxGas.toString() },
      allow: this.allowlist.list(),
    };
  }

  /** Checks every guard, then sends the sponsored transaction. Throws SponsorError on a refusal. */
  async relay(req: SponsorRequest): Promise<{ txHash: string; call: AllowedCall }> {
    const call = this.allowlist.check(req.target, req.data);
    const now = this.nowSec();
    if (!Number.isInteger(req.deadline) || req.deadline <= now || req.deadline > now + this.cfg.limits.maxDeadlineSec)
      throw new SponsorError('bad_deadline', `the deadline must be within ${this.cfg.limits.maxDeadlineSec} s from now`);
    const address = getAddress(req.address);
    const target = getAddress(req.target.toLowerCase());

    const state = await this.delegationOf(address);
    if (state === 'other') throw new SponsorError('account_not_supported', 'this address already runs other code (a contract or another delegate)');
    let authorizationList: Authorization[] | undefined;
    if (state === 'plain') {
      if (!req.authorization) throw new SponsorError('authorization_required', 'sign the EIP-7702 authorization first');
      authorizationList = [await this.checkAuthorization(address, req.authorization)];
    }

    const nonce = BigInt(await this.chain.getStorageAt(address, SPONSOR_NONCE_SLOT));
    const digest = TypedDataEncoder.hash(
      { ...SPONSOR_DOMAIN, chainId: this.cfg.chainId, verifyingContract: address },
      SPONSORED_CALL_TYPES,
      { target, data: req.data, nonce, deadline: req.deadline },
    );
    let signer: string;
    try {
      signer = recoverAddress(digest, req.signature);
    } catch {
      throw new SponsorError('bad_signature', 'the call signature is malformed');
    }
    if (signer !== address) throw new SponsorError('bad_signature', 'the call is not signed by this address for its current nonce');

    const reservation = this.limiter.reserve(req.accountId, address);
    let sent = false;
    try {
      const fee = await this.chain.maxFeePerGas();
      if (fee > this.cfg.limits.maxFeePerGas) throw new SponsorError('gas_price_too_high', 'Sepolia gas is above the sponsor cap right now');
      const tx: TransactionRequest = {
        from: this.chain.sponsorAddress,
        to: address,
        data: DELEGATE_IFACE.encodeFunctionData('execute', [target, req.data, req.deadline, req.signature]),
        value: 0n,
        chainId: this.cfg.chainId,
        ...(authorizationList ? { type: 4, authorizationList } : { type: 2 }),
      };
      let estimate: bigint;
      try {
        estimate = await this.chain.estimateGas(tx);
      } catch {
        throw new SponsorError('call_reverts', 'the call would revert');
      }
      if (estimate > this.cfg.limits.maxGas) throw new SponsorError('gas_cap', 'the call needs more gas than the sponsor pays for');
      const withMargin = (estimate * 12n) / 10n;
      const gasLimit = withMargin > this.cfg.limits.maxGas ? this.cfg.limits.maxGas : withMargin;
      // A small tip: Sepolia blocks are rarely full, and the cap bounds the total either way.
      const maxPriorityFeePerGas = SPONSOR_TIP_WEI < this.cfg.limits.maxFeePerGas ? SPONSOR_TIP_WEI : this.cfg.limits.maxFeePerGas;
      const res = await this.queue.run(async () => {
        const r = await this.chain.send({ ...tx, gasLimit, maxFeePerGas: this.cfg.limits.maxFeePerGas, maxPriorityFeePerGas });
        sent = true;
        return r;
      });
      // Addresses and hashes only: the sponsor key is never logged.
      this.log.info(`zama sponsor: ${call.contract}.${call.fn} for ${address} in ${res.hash}`);
      return { txHash: res.hash, call };
    } catch (err) {
      if (!sent) this.limiter.release(reservation);
      throw err;
    }
  }

  private async checkAuthorization(address: string, wire: WireAuthorization): Promise<Authorization> {
    let auth: Authorization;
    try {
      auth = {
        address: getAddress(wire.address),
        chainId: BigInt(wire.chainId),
        nonce: BigInt(wire.nonce),
        signature: Signature.from({ r: wire.r, s: wire.s, yParity: wire.yParity }),
      };
    } catch {
      throw new SponsorError('bad_authorization', 'the authorization is malformed');
    }
    if (auth.address !== this.cfg.delegate) throw new SponsorError('bad_authorization', 'the authorization must delegate to the skirm delegate');
    // chainId 0 would make it valid on every chain: refuse it.
    if (auth.chainId !== BigInt(this.cfg.chainId)) throw new SponsorError('bad_authorization', 'the authorization is for another chain');
    if (auth.nonce !== BigInt(await this.chain.getTransactionCount(address)))
      throw new SponsorError('bad_authorization', "the authorization nonce is not the account's current nonce");
    let signer: string;
    try {
      signer = verifyAuthorization({ address: auth.address, chainId: auth.chainId, nonce: auth.nonce }, auth.signature);
    } catch {
      throw new SponsorError('bad_authorization', 'the authorization signature is malformed');
    }
    if (signer !== address) throw new SponsorError('bad_authorization', 'the authorization is not signed by this address');
    return auth;
  }
}

/** The sponsor when it is configured (see sponsorConfig), else null with a warning (never the key). */
export function createGasSponsor(env: Record<string, string | undefined> = process.env, log: SponsorLog = console): GasSponsor | null {
  const res = sponsorConfig(env);
  if (!res.config) {
    if (env.ZAMA_SPONSOR_KEY?.trim()) log.warn(`zama sponsor: off (${res.reason})`);
    return null;
  }
  const provider = new JsonRpcProvider(res.config.rpcUrl, res.config.chainId, { staticNetwork: true });
  const wallet = new Wallet(res.key, provider);
  const chain: SponsorChain = {
    sponsorAddress: wallet.address,
    getCode: (a) => provider.getCode(a),
    getTransactionCount: (a) => provider.getTransactionCount(a, 'pending'),
    getStorageAt: (a, slot) => provider.getStorage(a, slot),
    maxFeePerGas: async () => {
      const f = await provider.getFeeData();
      return f.maxFeePerGas ?? f.gasPrice ?? 0n;
    },
    estimateGas: (tx) => provider.estimateGas(tx),
    send: (tx) => wallet.sendTransaction(tx),
  };
  return new GasSponsor(res.config, chain, new SponsorAllowlist(), undefined, operatorQueue(wallet.address), log);
}
