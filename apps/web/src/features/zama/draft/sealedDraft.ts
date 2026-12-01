// Sealed draft on SealedDraft (packages/fhevm, Sepolia): the contract calls and the pick flow the
// draft-mode ban screen runs behind NEXT_PUBLIC_ZAMA_ENABLED.
//
// Flow, per player: make sure the draft exists on chain (either client creates it, seats open, with
// the pool sizes and pick count the server sent in v2_draft `sealed`) → encrypt the picks in the
// browser (1-based indexes into this crew's pool, 0 = pass; one proof) → submitPicks → wait until the
// rival picked or the deadline passed → reveal (anyone) → public-decrypt through the relayer →
// finalizeReveal (anyone; the KMS proof is checked on chain). Every step after the submit is
// idempotent, so both clients run it and whoever gets there first does the work.
import { SealedDraftAbi } from '@skirm/fhevm/generated';
import { Contract, ZeroAddress, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import { encryptU8s, publicDecrypt, type EncryptedInputs, type Hex } from '@/lib/zama/fhe';
import { ZamaWalletError } from '@/lib/zama/wallet';
import { trackTx } from '@/lib/zama/steps';
import type { Team } from '@/lib/realtime/protocol';
import { FALLBACK_POLLS, sealedMatchKey, sideOf } from '@/features/zama/sealed/sealed';

export const DRAFT_STATUSES = ['none', 'open', 'revealing', 'revealed'] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

/** Most picks a side makes on chain (SealedDraft.MAX_PICKS): picks are always sent as three values. */
export const DRAFT_MAX_PICKS = 3;

/**
 * Seconds the on-chain pick window stays open. Shorter than the server's sealed window (180 s), so a
 * rival who never picks is resolved by the deadline with time left to reveal.
 */
export const DRAFT_WINDOW_S = 90;
/** How often the flow re-reads the draft while it waits. */
export const DRAFT_POLL_MS = 4_000;

/** The public draft header on chain. */
export interface ChainDraft {
  status: DraftStatus;
  /** Side 0 (team A), side 1 (team B), lower-case; the zero address is an open seat. */
  players: [string, string];
  picked: [boolean, boolean];
  poolSizes: [number, number];
  picks: number;
  /** Unix seconds. */
  deadline: number;
}

/** The deployed SealedDraft address, or a `not_deployed` error. */
export function draftAddress(): HexAddress {
  const address = zamaConfig.contracts.draft;
  if (!address) {
    throw new ZamaWalletError('not_deployed', 'SealedDraft is not deployed yet: deploy it from packages/fhevm or set NEXT_PUBLIC_ZAMA_DRAFT_ADDRESS.');
  }
  return address;
}

/** The contract calls the flow needs (an interface, so tests can fake the chain). */
export interface SealedDraftApi {
  read(key: Hex): Promise<ChainDraft>;
  create(key: Hex, poolSizes: [number, number], picks: number, windowS: number): Promise<void>;
  submit(key: Hex, side: 0 | 1, enc: EncryptedInputs): Promise<void>;
  reveal(key: Hex): Promise<void>;
  revealHandles(key: Hex): Promise<Hex[]>;
  /** Sends finalizeReveal; resolves the transaction hash (the proof link). */
  finalize(key: Hex, abiEncodedClearValues: Hex, decryptionProof: Hex): Promise<Hex>;
  /** Each side's revealed picks (1-based, 0 = pass). */
  revealed(key: Hex): Promise<[number[], number[]]>;
}

type Tx = { hash: string; wait: () => Promise<unknown> };

/** SealedDraft through ethers: reads on `runner`, writes signed by it (a JsonRpcSigner). */
export function sealedDraftApi(runner: ContractRunner, address: string = draftAddress()): SealedDraftApi {
  const c = new Contract(address, SealedDraftAbi, runner);
  const send = async (fn: string, ...args: unknown[]) => (await trackTx(() => c.getFunction(fn)(...args) as Promise<Tx>)).tx.hash as Hex;
  return {
    async read(key) {
      const d = (await c.getFunction('getDraft')(key)) as {
        players: string[];
        poolSizes: bigint[];
        picks: bigint;
        deadline: bigint;
        status: bigint;
        picked: boolean[];
      };
      return {
        status: DRAFT_STATUSES[Number(d.status)] ?? 'none',
        players: [String(d.players[0]).toLowerCase(), String(d.players[1]).toLowerCase()],
        picked: [!!d.picked[0], !!d.picked[1]],
        poolSizes: [Number(d.poolSizes[0]), Number(d.poolSizes[1])],
        picks: Number(d.picks),
        deadline: Number(d.deadline),
      };
    },
    create: async (key, poolSizes, picks, windowS) => void (await send('createDraft', key, ZeroAddress, ZeroAddress, poolSizes, picks, windowS)),
    submit: async (key, side, enc) => void (await send('submitPicks', key, side, [enc.handles[0], enc.handles[1], enc.handles[2]], enc.inputProof)),
    reveal: async (key) => void (await send('reveal', key)),
    revealHandles: async (key) => ((await c.getFunction('revealHandles')(key)) as string[]).map((h) => h as Hex),
    finalize: (key, clear, proof) => send('finalizeReveal', key, clear, proof),
    revealed: async (key) =>
      (await Promise.all([0, 1].map(async (s) => ((await c.getFunction('revealedPicks')(key, s)) as bigint[]).map(Number)))) as [number[], number[]],
  };
}

/**
 * The values submitPicks takes: each skill id's 1-based index in `pool` (null or an unknown id: a
 * pass, 0), padded with passes to three.
 */
export function pickValues(pool: readonly { skillId: string }[], skillIds: readonly (string | null)[]): number[] {
  const out = skillIds.slice(0, DRAFT_MAX_PICKS).map((id) => (id === null ? 0 : pool.findIndex((p) => p.skillId === id) + 1));
  while (out.length < DRAFT_MAX_PICKS) out.push(0);
  return out;
}

/** Where the flow is, for the ban screen. */
export type DraftStep = 'create' | 'encrypt' | 'submit' | 'waiting' | 'reveal' | 'finalize' | 'revealed';

export interface DraftOptions {
  api: SealedDraftApi;
  /** The relayer SDK instance (encrypt + public decrypt). */
  instance: Parameters<typeof encryptU8s>[0] & Parameters<typeof publicDecrypt>[0];
  contract: string;
  /** The player's EVM address. */
  user: string;
  matchId: string;
  team: Team;
  /** What the server sent in v2_draft `sealed`: both pools' sizes and the picks per crew. */
  poolSizes: [number, number];
  picks: number;
  /** The three values to submit (pickValues). */
  values: readonly number[];
  onStep?: (step: DraftStep, draft: ChainDraft) => void;
  signal?: AbortSignal;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Unix seconds now (tests). */
  now?: () => number;
}

export class DraftError extends Error {
  constructor(
    readonly code: 'seat_taken' | 'closed' | 'aborted',
    message: string,
  ) {
    super(message);
    this.name = 'DraftError';
  }
}

export interface DraftResult {
  draft: ChainDraft;
  /** Both sides' revealed picks (1-based, 0 = pass). */
  revealed: [number[], number[]];
  /** The finalizeReveal this tab sent, if it was this tab (else the rival's tab finalized). */
  finalizeTx: Hex | null;
}

const isZero = (a: string) => a === ZeroAddress.toLowerCase();
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Picks the player's bans and drives the draft to `revealed`. Resolves once both sides' picks are
 * public on chain (a side that never picked passes); throws DraftError when the seat is someone
 * else's, the window closed before this side picked, or `signal` aborts.
 */
export async function sealDraftPicks(o: DraftOptions): Promise<DraftResult> {
  const { api } = o;
  const key = sealedMatchKey(o.matchId);
  const side = sideOf(o.team);
  const user = o.user.toLowerCase();
  const sleep = o.sleep ?? defaultSleep;
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const check = () => {
    if (o.signal?.aborted) throw new DraftError('aborted', 'The sealed draft was stopped.');
  };

  let d = await api.read(key);
  if (d.status === 'none') {
    o.onStep?.('create', d);
    // The rival's client may create it first: then the create reverts and the re-read finds it.
    await api.create(key, o.poolSizes, o.picks, DRAFT_WINDOW_S).catch(() => undefined);
    d = await api.read(key);
    if (d.status === 'none') throw new Error('Could not open the draft on chain.');
  }
  check();

  if (!d.picked[side]) {
    const seat = d.players[side];
    if (!isZero(seat) && seat !== user) throw new DraftError('seat_taken', 'Another address already holds your side of this draft.');
    if (d.status !== 'open' || now() > d.deadline) throw new DraftError('closed', 'The sealed draft window closed before your ban landed.');
    o.onStep?.('encrypt', d);
    const enc = await encryptU8s(o.instance, o.contract, o.user, o.values);
    check();
    o.onStep?.('submit', d);
    await api.submit(key, side, enc);
    d = await api.read(key);
  } else if (d.players[side] !== user) {
    throw new DraftError('seat_taken', 'Another address already picked for your side of this draft.');
  }

  // Team A sends the reveal and finalize transactions; team B takes over only if they do not land
  // within a few polls, so both players are not asked to sign the same transaction.
  let idle = 0;
  let finalizeTx: Hex | null = null;
  const poll = () => sleep(o.pollMs ?? DRAFT_POLL_MS);
  for (;;) {
    check();
    const mine = side === 0 || idle >= FALLBACK_POLLS;
    if (d.status === 'revealed') {
      o.onStep?.('revealed', d);
      return { draft: d, revealed: await api.revealed(key), finalizeTx };
    }
    if (d.status === 'open' && ((d.picked[0] && d.picked[1]) || now() > d.deadline)) {
      // Both picked, or the rival never did and the deadline resolves it.
      o.onStep?.('reveal', d);
      // A revert (the other client revealed first) is harmless: the re-read sees `revealing`.
      if (mine) await api.reveal(key).catch(() => undefined);
      else idle++;
    } else if (d.status === 'revealing') {
      o.onStep?.('finalize', d);
      if (mine) {
        // The relayer can lag the reveal by a block or two; a failure is retried on the next poll.
        finalizeTx = await api
          .revealHandles(key)
          .then((handles) => publicDecrypt(o.instance, handles))
          .then((res) => api.finalize(key, res.abiEncodedClearValues, res.decryptionProof))
          .catch(() => null);
      } else idle++;
    } else {
      o.onStep?.('waiting', d);
    }
    await poll();
    d = await api.read(key);
  }
}
