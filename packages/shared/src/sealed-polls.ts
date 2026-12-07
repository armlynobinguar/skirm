// Sealed community votes (Zama FHEVM, packages/fhevm SealedPolls.sol), in plain TypeScript: the
// status names and limits, the weekly poll's key and end time, label trimming, and the tally the
// contract computes on ciphertexts, run here on plaintexts (tests, and the result bars). It has no
// runtime imports (packages/fhevm's Hardhat tests load it as CommonJS); the poll id is keccak256 of
// `pollIdPreimage(...)`, taken by the caller (ethers `id()`).

/** SealedPolls.Status, by index. */
export const POLL_STATUSES = ['none', 'open', 'closing', 'finalized'] as const;
export type PollStatus = (typeof POLL_STATUSES)[number];

/** The contract status name for a numeric status (unknown values read as 'none'). */
export function pollStatus(n: number | bigint): PollStatus {
  return POLL_STATUSES[Number(n)] ?? 'none';
}

/** SealedPolls.MIN_OPTIONS / MAX_OPTIONS / MAX_LABEL_BYTES / MAX_TITLE_BYTES. */
export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 8;
export const POLL_MAX_LABEL_BYTES = 32;
export const POLL_MAX_TITLE_BYTES = 64;

/** The weekly poll the operator opens: kind (in the poll id) and title (on chain). */
export const SKILL_OF_THE_WEEK = { kind: 'skill-of-the-week', title: 'Skill of the week' } as const;

/** What the poll id hashes: "skirm-poll:<kind>:<period>", e.g. "skirm-poll:skill-of-the-week:2026-W49". */
export function pollIdPreimage(kind: string, period: string): string {
  if (!/^[a-z0-9-]{1,40}$/.test(kind)) throw new Error(`poll kind "${kind}" must be lower-case letters, digits and dashes`);
  if (!/^[A-Za-z0-9-]{1,20}$/.test(period)) throw new Error(`poll period "${period}" is not a short token`);
  return `skirm-poll:${kind}:${period}`;
}

const DAY_MS = 86_400_000;

/** Midnight UTC of the Monday that starts the ISO week holding `at` (ms). */
function mondayUtc(at: number): number {
  const d = new Date(at);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const dow = (d.getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  return midnight - dow * DAY_MS;
}

/** The ISO 8601 week of `at` (ms, UTC) as "YYYY-Www", e.g. "2026-W49". */
export function isoWeek(at: number): string {
  // The ISO year is the year of the week's Thursday.
  const thursday = new Date(mondayUtc(at) + 3 * DAY_MS);
  const year = thursday.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((thursday.getTime() - jan1) / DAY_MS / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The week before the one holding `at`, as "YYYY-Www". */
export const previousIsoWeek = (at: number): string => isoWeek(mondayUtc(at) - DAY_MS);

/** When the ISO week holding `at` ends: the next Monday 00:00 UTC, in unix seconds. */
export const isoWeekEndSec = (at: number): number => Math.floor((mondayUtc(at) + 7 * DAY_MS) / 1000);

/** UTF-8 byte length. */
const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/** `text` trimmed to at most `maxBytes` of UTF-8 (with "…" when cut), never splitting a character. */
export function clampLabel(text: string, maxBytes = POLL_MAX_LABEL_BYTES): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (utf8Bytes(clean) <= maxBytes) return clean;
  const chars = [...clean];
  while (chars.length && utf8Bytes(`${chars.join('').trimEnd()}…`) > maxBytes) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

/** What the contract's tallies hold after these ballots (last ballot per voter; out-of-range is blank). */
export function pollTally(ballots: readonly (readonly [voter: string, choice: number])[], options: number): number[] {
  const last = new Map<string, number>();
  for (const [voter, choice] of ballots) last.set(voter.toLowerCase(), choice);
  const out = new Array<number>(options).fill(0);
  for (const choice of last.values()) if (Number.isInteger(choice) && choice >= 0 && choice < options) out[choice]!++;
  return out;
}

/** One result bar: its share of the counted ballots (0..100, rounded) and whether it is a winner. */
export interface PollShare {
  votes: number;
  percent: number;
  winner: boolean;
}

/** The result bars for the finalized totals (ties all win; nobody wins a poll with no votes). */
export function pollShares(results: readonly number[]): PollShare[] {
  const total = results.reduce((a, b) => a + b, 0);
  const top = Math.max(0, ...results);
  return results.map((votes) => ({ votes, percent: total ? Math.round((votes * 100) / total) : 0, winner: top > 0 && votes === top }));
}
