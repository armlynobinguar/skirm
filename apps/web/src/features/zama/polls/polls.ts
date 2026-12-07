// Sealed community votes on SealedPolls (packages/fhevm, Sepolia), behind NEXT_PUBLIC_ZAMA_ENABLED:
// the contract calls, the encrypt / decrypt steps and the pure helpers the Exchange's
// "Community vote 🔒" panel is built from.
//
// Voter: encrypt the option index in this tab and vote; nobody (other voters, the server, the
// operator) can read the ballot or the running tallies, so there is no crowd to follow. The page
// shows only "N sealed votes" until the week ends. Then anyone closes the poll and sends the
// relayer's KMS-proven totals with finalize (the worker does it too); the result bars link to that
// transaction. A voter can user-decrypt its own ballot at any time; nobody else ever can.
import { SealedPollsAbi } from '@skirm/fhevm/generated';
import { SKILL_OF_THE_WEEK, isoWeek, pollIdPreimage, pollStatus, previousIsoWeek, retryRead, waitForChain, withFreshKmsProof, type PollStatus, type WaitOptions } from '@skirm/shared';
import { Contract, id as keccakUtf8, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import { encryptU8, isZeroHandle, publicDecrypt, userDecryptUint, type EncryptedInput, type Hex, type TypedDataSigner } from '@/lib/zama/fhe';
import { ZamaWalletError } from '@/lib/zama/wallet';
import { trackTx } from '@/lib/zama/steps';

/** How often the panel re-reads the poll. */
export const POLL_REFRESH_MS = 15_000;
/** How far back the page looks for the finalize transaction (about 2 weeks of Sepolia blocks). */
export const FINALIZE_LOOKBACK_BLOCKS = 100_000;

/** The SealedPolls address, or a not_deployed error. */
export function pollsAddress(): HexAddress {
  const address = zamaConfig.contracts.polls;
  if (!address) {
    throw new ZamaWalletError('not_deployed', 'SealedPolls is not deployed yet: deploy packages/fhevm to Sepolia or set NEXT_PUBLIC_ZAMA_POLLS_ADDRESS.');
  }
  return address;
}

/** A poll's on-chain id: keccak256 of "skirm-poll:<kind>:<ISO week>" (the worker uses the same). */
export const pollKey = (week: string, kind: string = SKILL_OF_THE_WEEK.kind): Hex => keccakUtf8(pollIdPreimage(kind, week)) as Hex;

/** This week's and last week's "Skill of the week" ids. */
export function weeklyPollKeys(nowMs: number): { current: { week: string; id: Hex }; previous: { week: string; id: Hex } } {
  const week = isoWeek(nowMs);
  const prev = previousIsoWeek(nowMs);
  return { current: { week, id: pollKey(week) }, previous: { week: prev, id: pollKey(prev) } };
}

/** SealedPolls.getPoll, as the web reads it. */
export interface ChainPoll {
  status: PollStatus;
  /** Unix seconds. */
  endTime: number;
  allowlistOnly: boolean;
  voters: number;
  title: string;
  labels: string[];
  /** One total per option once finalized, else empty. */
  results: number[];
}

type Tx = { hash: string; wait: () => Promise<unknown> };

/** The SealedPolls calls the page needs (an interface, so tests fake the chain). */
export interface PollsApi {
  get(id: Hex): Promise<ChainPoll>;
  /** The caller's ballot handle (zero before it voted). */
  ballotOf(id: Hex, who: string): Promise<Hex>;
  isEligible(id: Hex, who: string): Promise<boolean>;
  tallyHandles(id: Hex): Promise<Hex[]>;
  /** The transaction that published the totals (PollFinalized), or null when not found. */
  finalizeTx(id: Hex): Promise<Hex | null>;
  vote(id: Hex, enc: EncryptedInput): Promise<string>;
  close(id: Hex): Promise<string>;
  finalize(id: Hex, abiEncodedClearValues: Hex, decryptionProof: Hex): Promise<string>;
}

/** getPoll's tuple as ChainPoll. */
export function parsePoll(p: { endTime: bigint; status: bigint; allowlistOnly: boolean; voters: bigint; title: string; labels: readonly string[]; results: readonly bigint[] }): ChainPoll {
  return {
    status: pollStatus(p.status),
    endTime: Number(p.endTime),
    allowlistOnly: !!p.allowlistOnly,
    voters: Number(p.voters),
    title: String(p.title),
    labels: [...p.labels].map(String),
    results: [...p.results].map(Number),
  };
}

/** SealedPolls through ethers: reads on `runner`, writes signed by it (a JsonRpcSigner). */
export function pollsApi(runner: ContractRunner, address: string = pollsAddress()): PollsApi {
  const c = new Contract(address, SealedPollsAbi, runner);
  const send = async (fn: string, ...args: unknown[]) => {
    const { tx } = await trackTx(() => c.getFunction(fn)(...args) as Promise<Tx>);
    return tx.hash;
  };
  return {
    get: async (id) => parsePoll(await c.getFunction('getPoll')(id)),
    ballotOf: async (id, who) => (await c.getFunction('ballotOf')(id, who)) as Hex,
    isEligible: async (id, who) => !!(await c.getFunction('isEligible')(id, who)),
    tallyHandles: async (id) => [...((await c.getFunction('tallyHandles')(id)) as string[])] as Hex[],
    async finalizeTx(id) {
      const provider = c.runner?.provider;
      if (!provider) return null;
      const latest = await provider.getBlockNumber();
      const events = await c.queryFilter(c.getEvent('PollFinalized')(id), Math.max(0, latest - FINALIZE_LOOKBACK_BLOCKS));
      return (events[0]?.transactionHash as Hex | undefined) ?? null;
    },
    vote: (id, enc) => send('vote', id, enc.handle, enc.inputProof),
    close: (id) => send('close', id),
    finalize: (id, clear, proof) => send('finalize', id, clear, proof),
  };
}

/** Encrypts the option index for `contract`, to be sent by `user` (the same index the labels use). */
export const encryptChoice = (instance: Parameters<typeof encryptU8>[0], contract: string, user: string, option: number) => encryptU8(instance, contract, user, option);

/** What a viewer sees of the poll right now. */
export type PollPhase =
  /** No poll under this id. */
  | 'none'
  /** Ballots are open. */
  | 'open'
  /** The end time passed; the totals wait for close and their KMS-checked finalize. */
  | 'ending'
  | 'finalized';

/** The end time decides on screen even before anyone's close lands on chain. */
export function pollPhase(p: Pick<ChainPoll, 'status' | 'endTime'> | null, nowSec: number): PollPhase {
  if (!p || p.status === 'none') return 'none';
  if (p.status === 'finalized') return 'finalized';
  if (p.status === 'open' && nowSec < p.endTime) return 'open';
  return 'ending';
}

/** "No votes yet", "1 sealed vote", "12 sealed votes". */
export function sealedVotesLabel(n: number): string {
  if (n === 0) return 'No votes yet';
  return `${n} sealed vote${n === 1 ? '' : 's'}`;
}

/** "Mon 7 Dec, 00:00" in the viewer's time zone. */
export function endLabel(endTimeSec: number, locale?: string): string {
  return new Date(endTimeSec * 1000).toLocaleString(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/**
 * Closes an ended poll if nobody did yet, then finalizes it with the KMS-signed totals. Whoever gets
 * there first does it (the worker, or any viewer); a second caller's transaction would revert, so
 * this re-reads first.
 */
export async function closeAndFinalize(api: PollsApi, instance: Parameters<typeof publicDecrypt>[0], id: Hex, wait: WaitOptions = {}): Promise<ChainPoll> {
  let p = await retryRead(() => api.get(id), wait);
  if (p.status === 'open') {
    await api.close(id);
    p = await waitForChain(() => api.get(id), (x) => x.status !== 'open', { what: 'the vote to close', ...wait });
  }
  if (p.status === 'closing') {
    const handles = await api.tallyHandles(id);
    // A rejected KMS proof (KMSInvalidSigner) is fetched again and resent.
    await withFreshKmsProof(
      () => publicDecrypt(instance, handles),
      (res) => api.finalize(id, res.abiEncodedClearValues, res.decryptionProof),
    );
    p = await waitForChain(() => api.get(id), (x) => x.status === 'finalized', { what: 'the totals', ...wait });
  }
  return p;
}

/** User-decrypts the caller's own ballot (null if it never voted). Only the voter holds access. */
export async function revealMyVote(instance: Parameters<typeof userDecryptUint>[0], signer: TypedDataSigner, contract: string, ballot: Hex): Promise<number | null> {
  if (isZeroHandle(ballot)) return null;
  return Number(await userDecryptUint(instance, signer, { handle: ballot, contractAddress: contract }));
}
