// Sealed tournament seeding on SealedTournament (packages/fhevm, Sepolia; not deployed yet), behind
// NEXT_PUBLIC_ZAMA_ENABLED: the chain reads and writes the tournament page's "Sealed seeding" card is
// built from.
//
// Join: link the wallet to the account (once), make SealedTournament a cSKIRM operator (once, when
// there is a fee), `register` (the contract pulls the posted fee by confidential transfer), then the
// api seats the player after checking the seat on chain. Seeding: the api's operator draws the seed
// on chain when the field is full and reveals it with a KMS proof; "Recompute bracket" re-reads the
// seed, the entrant list and the bracket straight from Sepolia (no api involved) and re-runs the
// shared shuffle in this tab. Prizes: "Your prize 🔒 · Reveal" user-decrypts the caller's own prize.
import { SealedTournamentAbi } from '@skirm/fhevm/generated';
import { checkSealedBracket, sealedTournamentStatus, type BracketCheck, type SealedTournamentStatus } from '@skirm/shared';
import { Contract, id as keccakUtf8, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import { isZeroHandle, userDecryptUint, type Hex, type TypedDataSigner } from '@/lib/zama/fhe';
import { ZamaWalletError } from '@/lib/zama/wallet';
import { trackTx } from '@/lib/zama/steps';

/** The SealedTournament address, or a not_deployed error. */
export function tournamentAddress(): HexAddress {
  const address = zamaConfig.contracts.tournament;
  if (!address) {
    throw new ZamaWalletError('not_deployed', 'SealedTournament is not deployed yet: deploy packages/fhevm to Sepolia or set NEXT_PUBLIC_ZAMA_TOURNAMENT_ADDRESS.');
  }
  return address;
}

/** The tournament's on-chain key: keccak256 of its id (the api computes the same). */
export const tournamentKey = (tournamentId: string): Hex => keccakUtf8(tournamentId) as Hex;

/** SealedTournament.getTournament, as the page reads it. */
export interface ChainTournament {
  status: SealedTournamentStatus;
  size: number;
  entrants: number;
  /** cSKIRM base units. */
  entryFee: bigint;
  /** The verified seed (decimal) once seeded, else null. */
  seed: string | null;
  champion: string | null;
  runnerUp: string | null;
}

/** One seat, as `entryOf` returns it. */
export interface ChainEntry {
  registered: boolean;
  paid: boolean;
  refunded: boolean;
  prize: Hex;
}

type Tx = { hash: string; wait: () => Promise<unknown> };

/** The SealedTournament calls the page needs (an interface, so tests fake the chain). */
export interface TournamentApi {
  get(tournamentId: string): Promise<ChainTournament>;
  entrants(tournamentId: string): Promise<string[]>;
  bracket(tournamentId: string): Promise<string[]>;
  entry(tournamentId: string, who: string): Promise<ChainEntry>;
  register(tournamentId: string): Promise<string>;
  refund(tournamentId: string, who: string): Promise<string>;
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const who = (a: string) => (a && a !== ZERO_ADDRESS ? a.toLowerCase() : null);

/** getTournament's tuple as ChainTournament. */
export function parseTournament(t: { size: bigint; entrants: bigint; status: bigint; entryFee: bigint; seed: bigint; champion: string; runnerUp: string }): ChainTournament {
  const status = sealedTournamentStatus(t.status);
  return {
    status,
    size: Number(t.size),
    entrants: Number(t.entrants),
    entryFee: BigInt(t.entryFee),
    seed: status === 'running' || status === 'done' ? BigInt(t.seed).toString() : null,
    champion: who(t.champion),
    runnerUp: who(t.runnerUp),
  };
}

/** SealedTournament through ethers: reads on `runner`, writes signed by it (a JsonRpcSigner). */
export function tournamentApi(runner: ContractRunner, address: string = tournamentAddress()): TournamentApi {
  const c = new Contract(address, SealedTournamentAbi, runner);
  const send = async (fn: string, ...args: unknown[]) => {
    const { tx } = await trackTx(() => c.getFunction(fn)(...args) as Promise<Tx>);
    return tx.hash;
  };
  const lower = (xs: readonly string[]) => xs.map((a) => a.toLowerCase());
  return {
    get: async (id) => parseTournament(await c.getFunction('getTournament')(tournamentKey(id))),
    entrants: async (id) => lower((await c.getFunction('entrantsOf')(tournamentKey(id))) as string[]),
    bracket: async (id) => lower((await c.getFunction('bracketOf')(tournamentKey(id))) as string[]),
    async entry(id, player) {
      const [registered, paid, refunded, , , prize] = (await c.getFunction('entryOf')(tournamentKey(id), player)) as [boolean, boolean, boolean, string, string, string];
      return { registered: !!registered, paid: !!paid, refunded: !!refunded, prize: prize as Hex };
    },
    register: (id) => send('register', tournamentKey(id)),
    refund: (id, player) => send('refund', tournamentKey(id), player),
  };
}

export interface RecomputeResult extends BracketCheck {
  seed: string;
  /** The bracket as the contract stored it. */
  published: string[];
  /** The api's first round agrees with the chain's bracket (null when the api has no seats to compare). */
  apiAgrees: boolean | null;
}

/**
 * "Recompute bracket": reads the seed, the entrants (registration order) and the stored bracket from
 * Sepolia, re-runs the shuffle here and compares. `apiFirstRound`, the api's round-1 pairs as seat
 * addresses (host, guest per match), is checked against the same bracket.
 */
export async function recomputeBracket(api: TournamentApi, tournamentId: string, apiFirstRound: readonly (readonly [string | null, string | null])[] = []): Promise<RecomputeResult> {
  const t = await api.get(tournamentId);
  if (!t.seed) throw new Error('The bracket has not been seeded on Sepolia yet.');
  const [entrants, published] = await Promise.all([api.entrants(tournamentId), api.bracket(tournamentId)]);
  const check = checkSealedBracket(t.seed, entrants, published);
  const flat = apiFirstRound.flatMap(([a, b]) => [a?.toLowerCase() ?? null, b?.toLowerCase() ?? null]);
  const apiAgrees = flat.length === 0 || flat.some((a) => a === null) ? null : flat.every((a, i) => a === check.expected[i]);
  return { ...check, seed: t.seed, published, apiAgrees };
}

/**
 * User-decrypts the caller's prize (only its wallet holds ACL access). Null when it was paid none
 * (not a finalist, the runner-up of a field where nobody else paid, or a free tournament).
 */
export async function revealPrize(
  instance: Parameters<typeof userDecryptUint>[0],
  signer: TypedDataSigner,
  contract: string,
  entry: ChainEntry,
): Promise<bigint | null> {
  if (isZeroHandle(entry.prize)) return null;
  return userDecryptUint(instance, signer, { handle: entry.prize, contractAddress: contract });
}

/** The api's round-1 matches as seat-address pairs, slot order (for the bracket cross-check). */
export function firstRoundSeats(
  matches: readonly { round: number; slot: number; hostId: string; guestId: string | null }[],
  entries: readonly { account: { id: string }; evmAddress?: string | null }[],
): [string | null, string | null][] {
  const address = new Map(entries.map((e) => [e.account.id, e.evmAddress ?? null]));
  return matches
    .filter((m) => m.round === 1)
    .sort((a, b) => a.slot - b.slot)
    .map((m) => [address.get(m.hostId) ?? null, m.guestId ? (address.get(m.guestId) ?? null) : null]);
}
