// Secret missions (Zama, SecretMissions.sol on Sepolia): daily quests with a hidden target. The
// mission's type is public, its N is drawn on chain under FHE and opens only once the day is over.
// These routes read the public record and pay the reward through the quest reward path once the
// reveal is in: with N public, the server recomputes the player's metric for each ranked match it
// stored that day (the same @skirm/shared secretMissionMetric it encrypted and submitted).
//
//   GET  /zama/secret-mission                today's and yesterday's missions (public)
//   POST /zama/secret-mission/claim { day }  claims a revealed day's reward (needs a linked EVM address)
//
// Both answer 404 `missions_disabled` unless ZAMA_ENABLED is on and SecretMissions is deployed.
import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import type { AccountRow } from '@skirm/db';
import type { ChainMission, SecretMissionReader } from '@skirm/server';
import {
  SECRET_MISSION_QUEST_ID,
  SECRET_MISSION_REWARD_CREDITS,
  questDay,
  secretMissionDay,
  secretMissionMet,
  secretMissionMetric,
  secretMissionSpec,
  secretMissionTitle,
} from '@skirm/shared';
import { z } from 'zod';
import { CurrentAccount, Public, mustAccount } from '../auth';
import { DEPS, type ApiDeps } from '../deps';
import { ApiError } from '../errors';
import { parse } from '../validation';

const DAY_MS = 86_400_000;
const claimBody = z.object({ day: z.number().int().min(0).max(1_000_000) }).strict();

const disabled = () => new ApiError(404, 'missions_disabled', 'secret missions are not enabled on this server');

/** The public view of one day's mission (N and the count only once revealed). */
export function missionView(m: ChainMission) {
  if (!m.set) return { day: m.day, set: false as const };
  const spec = secretMissionSpec(m.kind);
  return {
    day: m.day,
    set: true as const,
    kind: spec.kind,
    op: spec.op,
    title: secretMissionTitle(m.kind, m.target),
    /** The UTC instant the day ends: the reveal opens then. */
    endsAt: new Date((m.day + 1) * DAY_MS).toISOString(),
    revealed: m.revealed,
    target: m.target,
    completions: m.completions,
    submissions: m.submissions,
  };
}

@Controller('zama/secret-mission')
export class SecretMissionsController {
  constructor(@Inject(DEPS) private readonly deps: ApiDeps) {}

  private reader(): SecretMissionReader {
    if (!this.deps.secretMissions) throw disabled();
    return this.deps.secretMissions;
  }

  @Get()
  @Public()
  async current() {
    const reader = this.reader();
    const today = secretMissionDay(this.deps.repos.quests.now());
    const [t, y] = await Promise.all([reader.mission(today), reader.mission(today - 1)]);
    return { contract: reader.address, today: missionView(t), yesterday: missionView(y) };
  }

  @Post('claim')
  @HttpCode(200)
  async claim(@Body() body: unknown, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const reader = this.reader();
    const { day } = parse(claimBody, body);
    if (!account.evmAddress) throw new ApiError(422, 'evm_link_required', 'link an EVM address to take part in secret missions');
    const m = await reader.mission(day);
    if (!m.set) throw new ApiError(404, 'no_mission', 'there was no secret mission that day');
    if (!m.revealed || m.target === null) throw new ApiError(409, 'not_revealed', 'the mission is revealed once its day is over');
    const { quests } = this.deps.repos;
    const start = day * DAY_MS;
    const matches = (await quests.matches(account.id, new Date(start))).filter((q) => q.ranked && q.endedAt < start + DAY_MS);
    const met = matches.some((q) =>
      secretMissionMet(m.kind, secretMissionMetric(m.kind, { ...q, rivalDelivered: q.rivalDelivered ?? 0 }), m.target!),
    );
    if (!met) throw new ApiError(409, 'not_completed', 'no ranked match that day met the mission');
    const res = await quests.claim({
      accountId: account.id,
      questId: SECRET_MISSION_QUEST_ID,
      period: 'daily',
      periodKey: questDay(start),
      rewardCredits: SECRET_MISSION_REWARD_CREDITS,
    });
    if (!res.ok) throw new ApiError(409, res.error, res.message);
    return { day, rewardCredits: SECRET_MISSION_REWARD_CREDITS, allowanceLeft: res.allowanceLeft };
  }
}
