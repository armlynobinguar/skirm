// Secret missions (Zama FHEVM, packages/fhevm SecretMissions.sol), in plain TypeScript: the mission
// types, the range each hidden target N is drawn from, and the per-match metric the game server
// encrypts and submits. One mission a UTC day: its TYPE is public, its N is drawn on chain with
// FHE randomness (nobody, the operator included, can read it), each ranked match is checked against
// it under FHE, and N plus the number of players who completed it open at the end of the day.
//
// The metrics are the ones a stored ranked match row already holds (winner, reason, ticks, the two
// scores and the crew's talk count), so the reward check after the reveal recomputes them from the
// database. It has no runtime imports (packages/fhevm's Hardhat tests load it as CommonJS).

/** A mission type: index in this list = the contract's `kind`. */
export type SecretMissionKind = 'goal_rounds' | 'quiet_win' | 'win_margin';

export interface SecretMissionSpec {
  kind: SecretMissionKind;
  /** The contract's kind id. */
  id: number;
  /** How the metric is compared with N under FHE: metric <= N, or metric == N. */
  op: 'le' | 'eq';
  /** N = min + a random value in 0 .. span - 1 (span is a power of two: FHE.randEuint16's bound). */
  min: number;
  span: number;
  /** The public mission text, with N filled in (a number, or a lock before the reveal). */
  title(n: string): string;
}

/** The metric of a match that cannot count (a loss, a draw, a win the type does not accept). */
export const SECRET_MISSION_NOT_MET = 65_535;

export const SECRET_MISSIONS: readonly SecretMissionSpec[] = Object.freeze([
  // Ranked plays Normal: 150 rounds (ticks of 2 s). N lands between 2:00 and about 4:06 of play.
  { kind: 'goal_rounds', id: 0, op: 'le', min: 60, span: 64, title: (n: string) => `Deliver the goal in at most ${n} rounds` },
  // Talk is the crew's team lines (debrief talk.sent). N is 2 .. 17 lines.
  { kind: 'quiet_win', id: 1, op: 'le', min: 2, span: 16, title: (n: string) => `Win a match sending at most ${n} lines of talk` },
  // Your delivered minus the rival's, on a win. N is 1 or 2.
  { kind: 'win_margin', id: 2, op: 'eq', min: 1, span: 2, title: (n: string) => `Win by exactly ${n} delivered` },
]);

/** The spec of a kind (by name or contract id); throws on anything else. */
export function secretMissionSpec(kind: SecretMissionKind | number): SecretMissionSpec {
  const spec = typeof kind === 'number' ? SECRET_MISSIONS[kind] : SECRET_MISSIONS.find((m) => m.kind === kind);
  if (!spec) throw new RangeError(`unknown secret mission kind ${String(kind)}`);
  return spec;
}

/** The mission's public text: `N = 🔒` before the reveal, the number after. */
export function secretMissionTitle(kind: SecretMissionKind | number, target: number | null): string {
  return secretMissionSpec(kind).title(target === null ? 'N = 🔒' : String(target));
}

/** One ended ranked match from a player's side (a subset of @skirm/shared QuestMatch, plus the rival's score). */
export interface SecretMissionMatch {
  outcome: 'win' | 'loss' | 'draw';
  /** goal | time | eliminated. */
  reason: string | null;
  ticks: number | null;
  /** The player's crew's score. */
  delivered: number;
  /** The rival crew's score. */
  rivalDelivered: number;
  /** Lines the player's crew sent (debrief talk.sent). */
  talkSent: number;
}

const clampU16 = (n: number) => Math.max(0, Math.min(SECRET_MISSION_NOT_MET - 1, Math.floor(n)));

/** The value the server encrypts for one match (SECRET_MISSION_NOT_MET when the match cannot count). */
export function secretMissionMetric(kind: SecretMissionKind | number, m: SecretMissionMatch): number {
  const spec = secretMissionSpec(kind);
  if (m.outcome !== 'win') return SECRET_MISSION_NOT_MET;
  switch (spec.kind) {
    case 'goal_rounds':
      return m.reason === 'goal' && m.ticks !== null ? clampU16(m.ticks) : SECRET_MISSION_NOT_MET;
    case 'quiet_win':
      return clampU16(m.talkSent);
    case 'win_margin':
      return clampU16(m.delivered - m.rivalDelivered);
  }
}

/** What the contract computes under FHE, on plaintexts (the reward check after the reveal). */
export function secretMissionMet(kind: SecretMissionKind | number, metric: number, target: number): boolean {
  if (metric === SECRET_MISSION_NOT_MET) return false;
  return secretMissionSpec(kind).op === 'eq' ? metric === target : metric <= target;
}

/** The contract's day number: unix seconds / 86400 (the UTC day). */
export function secretMissionDay(nowMs: number): number {
  return Math.floor(nowMs / 86_400_000);
}

/** The day's mission type: a fixed rotation, so every instance sets the same one. */
export function secretMissionKindForDay(day: number): SecretMissionKind {
  return SECRET_MISSIONS[((day % SECRET_MISSIONS.length) + SECRET_MISSIONS.length) % SECRET_MISSIONS.length]!.kind;
}

/** The quest id and reward a completed secret mission claims (the daily quest reward path). */
export const SECRET_MISSION_QUEST_ID = 'secret_mission';
export const SECRET_MISSION_REWARD_CREDITS = 10;
