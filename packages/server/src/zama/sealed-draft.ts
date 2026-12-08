// Sealed draft (Zama FHEVM on Sepolia): the game server's read side of packages/fhevm
// SealedDraft.sol. In draft mode each crew bans skills the rival crew has equipped; taken in turns,
// whoever bans second sees the first ban and can answer it. A sealed draft has both players submit
// their bans at once as encrypted pool indexes; once the reveal is finalized the contract holds the
// verified plaintexts, and this module reads them back and turns them into the skills banned. The
// server holds no key and sends no transaction: it only reads.
//
// Gated by ZAMA_ENABLED. Env: SEPOLIA_RPC_URL, and optionally ZAMA_DRAFT_ADDRESS (default: the
// SealedDraft address in packages/fhevm/deployments/sepolia.json, via @skirm/fhevm/generated; null
// until it is deployed, which keeps the feature off).
import { SealedDraftAbi, sepolia } from '@skirm/fhevm/generated';
import { Contract, JsonRpcProvider } from 'ethers';
import { sealedMatchKey, sideOf, zamaServerConfig } from './sealed-match';

export const SEALED_DRAFT_STATUSES = ['none', 'open', 'revealing', 'revealed'] as const;
/** SealedDraft.Status, by name. */
export type SealedDraftStatus = (typeof SEALED_DRAFT_STATUSES)[number];

/** What the chain says about one draft. */
export interface SealedDraftState {
  status: SealedDraftStatus;
  /** Side 0 (team A) and side 1 (team B), lower-case; the zero address is a seat nobody claimed. */
  players: [string, string];
  /** Whether each side submitted its picks. */
  picked: [boolean, boolean];
  /** How many items each side picks from. */
  poolSizes: [number, number];
  /** Picks per side. */
  picks: number;
  /** Unix seconds after which no pick lands and the reveal opens what was picked. */
  deadline: number;
  /** The verified picks per side (1-based pool indexes, 0 = pass), once status is `revealed`; else null. */
  revealed: [number[], number[]] | null;
}

/** Reads a draft from SealedDraft (mocked in tests). */
export interface SealedDraftReader {
  read(matchId: string): Promise<SealedDraftState>;
}

export interface SealedDraftConfig {
  enabled: boolean;
  rpcUrl: string;
  /** SealedDraft address, or null when it is not deployed (the feature then stays off). */
  draftAddress: string | null;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** ZAMA_ENABLED, SEPOLIA_RPC_URL (as for sealed loadouts), ZAMA_DRAFT_ADDRESS (else the deployments file). */
export function sealedDraftConfig(env: Record<string, string | undefined> = process.env): SealedDraftConfig {
  const base = zamaServerConfig(env);
  const override = env.ZAMA_DRAFT_ADDRESS?.trim();
  return {
    enabled: base.enabled,
    rpcUrl: base.rpcUrl,
    draftAddress: override && ADDRESS_RE.test(override) ? override : (sepolia.contracts.SealedDraft ?? null),
  };
}

/** SealedDraft.getDraft and revealedPicks, as the reader parses them (exported for tests). */
export function parseDraft(
  d: { players: readonly string[]; poolSizes: readonly bigint[]; picks: bigint; deadline: bigint; status: bigint; picked: readonly boolean[] },
  revealed: [readonly bigint[], readonly bigint[]] | null,
): SealedDraftState {
  const status = SEALED_DRAFT_STATUSES[Number(d.status)] ?? 'none';
  const picks = Number(d.picks);
  return {
    status,
    players: [String(d.players[0]).toLowerCase(), String(d.players[1]).toLowerCase()],
    picked: [!!d.picked[0], !!d.picked[1]],
    poolSizes: [Number(d.poolSizes[0]), Number(d.poolSizes[1])],
    picks,
    deadline: Number(d.deadline),
    revealed: status === 'revealed' && revealed ? [revealed[0].slice(0, picks).map(Number), revealed[1].slice(0, picks).map(Number)] : null,
  };
}

/** SealedDraft over JSON-RPC (ethers). The draft id is the match's on-chain key (sealedMatchKey). */
export class EthersSealedDraftReader implements SealedDraftReader {
  private readonly contract: Contract;

  constructor(address: string, rpcUrl: string) {
    this.contract = new Contract(address, SealedDraftAbi, new JsonRpcProvider(rpcUrl, sepolia.chainId, { staticNetwork: true }));
  }

  async read(matchId: string): Promise<SealedDraftState> {
    const key = sealedMatchKey(matchId);
    const d = await this.contract.getFunction('getDraft')(key);
    let revealed: [bigint[], bigint[]] | null = null;
    if (SEALED_DRAFT_STATUSES[Number(d.status)] === 'revealed') {
      revealed = (await Promise.all([0, 1].map((s) => this.contract.getFunction('revealedPicks')(key, s)))) as [bigint[], bigint[]];
    }
    return parseDraft(d, revealed);
  }
}

/** The reader when the feature is on and SealedDraft is deployed, else null. */
export function createSealedDraftReader(cfg: SealedDraftConfig = sealedDraftConfig()): SealedDraftReader | null {
  if (!cfg.enabled || !cfg.draftAddress) return null;
  return new EthersSealedDraftReader(cfg.draftAddress, cfg.rpcUrl);
}

export class SealedDraftError extends Error {
  constructor(
    readonly code: 'not_revealed' | 'wrong_player' | 'wrong_pool',
    message: string,
  ) {
    super(message);
    this.name = 'SealedDraftError';
  }
}

/**
 * The picks `team` sealed, as the chain revealed them: 0-based indexes into the pool that side picked
 * from, passes dropped. The contract already turned duplicates and out-of-range picks into passes
 * under FHE; this checks again (so a forged state cannot ban twice). A side that never picked has no
 * picks. Refuses a draft that is not revealed yet, a seat held by another address than the one the
 * player declared, and a draft created with another pool size or pick count than the server's.
 */
export function revealedDraftPicks(state: SealedDraftState, team: 'A' | 'B', address: string, poolSize: number, picks: number): number[] {
  if (state.status !== 'revealed' || !state.revealed) throw new SealedDraftError('not_revealed', `the sealed draft is not revealed yet (${state.status})`);
  const side = sideOf(team);
  if (state.poolSizes[side] !== poolSize || state.picks !== picks) {
    throw new SealedDraftError('wrong_pool', `the sealed draft was created for another pool (${state.poolSizes[side]} items, ${state.picks} picks)`);
  }
  if (!state.picked[side]) return [];
  if (state.players[side] !== address.toLowerCase()) throw new SealedDraftError('wrong_player', `side ${team} was picked by another address`);
  const out: number[] = [];
  for (const p of state.revealed[side]!.slice(0, picks)) {
    if (p >= 1 && p <= poolSize && !out.includes(p - 1)) out.push(p - 1);
  }
  return out;
}
