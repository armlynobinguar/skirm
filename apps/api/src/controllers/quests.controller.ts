// /quests*, /achievements*: daily and weekly quests drawn per UTC day and week, the play streak,
// and permanent achievements with optional soulbound badges (@skirm/shared quests).
// Progress is derived from the player's ended matches; a quest reward refills the day's free
// allowance (QuestsRepo.claim), an achievement may grant a premium cosmetic when it unlocks.
//
// Badges. With Zama on (deps.zamaBadges: ZAMA_ENABLED, SkirmBadges deployed, an operator key) a
// badge is minted on Sepolia to the player's linked EVM address, with the stat behind it encrypted
// by the server (only the holder can decrypt it): on its own when the achievement unlocks and the
// address is linked, or with POST /achievements/:id/badge. Otherwise the legacy NEAR `badges`
// contract (a no-op `local` record without a NEAR signer) as before.
import { Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import type { AccountRow, AchievementRow, QuestClaimRow } from '@skirm/db';
import { badgeTokenId, zamaBadgeId } from '@skirm/server';
import {
  ACHIEVEMENTS,
  achievementById,
  achievementStat,
  achievementStats,
  cosmeticById,
  drawQuests,
  playStreak,
  questProgress,
  questReward,
  questWindow,
  type AchievementDef,
  type AchievementStats,
  type QuestDef,
  type QuestMatch,
  type QuestWindow,
} from '@skirm/shared';
import { CurrentAccount, mustAccount } from '../auth';
import { DEPS, type ApiDeps } from '../deps';
import { ApiError, notFound } from '../errors';

const iso = (d: Date | number | null | undefined) =>
  d === null || d === undefined ? null : new Date(d).toISOString();

function questView(q: QuestDef, w: QuestWindow, matches: readonly QuestMatch[], claim?: QuestClaimRow) {
  const progress = questProgress(q, w, matches);
  const done = progress >= q.target;
  return {
    id: q.id,
    period: q.period,
    title: q.title,
    target: q.target,
    progress,
    done,
    claimed: !!claim,
    claimable: done && !claim,
    rewardCredits: questReward(q.period),
    credited: claim?.credited ?? null,
  };
}

/** Token ids of badges minted on Sepolia (SkirmBadges): `sepolia:<badgeId>`. */
const SEPOLIA_TOKEN_PREFIX = 'sepolia:';
/** A pending Sepolia mint older than this was lost with its process: a new mint may take it over. */
export const STALE_BADGE_MINT_MS = 10 * 60_000;

function badgeView(row: AchievementRow | undefined) {
  if (!row || row.badgeStatus === 'none') return null;
  const done = row.badgeStatus === 'minted' || row.badgeStatus === 'local';
  return {
    status: row.badgeStatus,
    /** Where the badge lives: SkirmBadges on Sepolia, the legacy NEAR contract, or a local record. */
    chain: row.badgeTokenId?.startsWith(SEPOLIA_TOKEN_PREFIX)
      ? ('sepolia' as const)
      : row.badgeStatus === 'local'
        ? ('local' as const)
        : ('near' as const),
    tokenId: row.badgeTokenId,
    txHash: row.badgeTx,
    owner: row.badgeOwner,
    mintedAt: done ? iso(row.badgeAt) : null,
  };
}

@Controller()
export class QuestsController {
  constructor(@Inject(DEPS) private readonly deps: ApiDeps) {}

  private async board(accountId: string) {
    const { quests } = this.deps.repos;
    const now = quests.now();
    const daily = questWindow('daily', now);
    const weekly = questWindow('weekly', now);
    const [matches, claims, days, credits] = await Promise.all([
      quests.matches(accountId, new Date(weekly.startsAt)),
      quests.claims(accountId, [...new Set([daily.key, weekly.key])]),
      quests.playDays(accountId),
      this.deps.repos.ledger.balance(accountId),
    ]);
    const claimOf = (q: QuestDef, w: QuestWindow) =>
      claims.find((c) => c.questId === q.id && c.periodKey === w.key);
    const section = (w: QuestWindow) => ({
      key: w.key,
      endsAt: iso(w.endsAt),
      quests: drawQuests(w).map((q) => questView(q, w, matches, claimOf(q, w))),
    });
    return {
      daily: section(daily),
      weekly: section(weekly),
      streak: playStreak(days, now),
      allowanceLeft: credits.allowanceLeft,
      windows: { daily, weekly },
      matches,
    };
  }

  @Get('quests')
  async list(@CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const { daily, weekly, streak, allowanceLeft } = await this.board(account.id);
    return { daily, weekly, streak, allowanceLeft };
  }

  /**
   * Claims a finished quest of the current day or week. 404 when it is not drawn now, 409
   * `quest_incomplete`, `already_claimed`, or `allowance_full` (nothing spent today to refill).
   */
  @Post('quests/:id/claim')
  @HttpCode(200)
  async claim(@Param('id') id: string, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const board = await this.board(account.id);
    const found = (['daily', 'weekly'] as const)
      .map((p) => ({ w: board.windows[p], q: drawQuests(board.windows[p]).find((q) => q.id === id) }))
      .find((x) => x.q);
    if (!found?.q) throw notFound('quest');
    const { q, w } = found;
    if (questProgress(q, w, board.matches) < q.target)
      throw new ApiError(409, 'quest_incomplete', 'finish the quest first');
    const res = await this.deps.repos.quests.claim({
      accountId: account.id,
      questId: q.id,
      period: q.period,
      periodKey: w.key,
      rewardCredits: questReward(q.period),
    });
    if (!res.ok) {
      if (res.error === 'unknown_account') throw notFound('account');
      throw new ApiError(409, res.error, res.message);
    }
    return {
      quest: questView(q, w, board.matches, res.claim),
      credited: res.claim.credited,
      allowanceLeft: res.allowanceLeft,
    };
  }

  /** Records achievements newly met (granting their cosmetics) and returns every row. */
  private async syncAchievements(accountId: string) {
    const { quests } = this.deps.repos;
    const [matches, days, claimed, rows] = await Promise.all([
      quests.matches(accountId),
      quests.playDays(accountId),
      quests.claimCount(accountId),
      quests.achievements(accountId),
    ]);
    const streak = playStreak(days, quests.now());
    const stats = achievementStats(matches, streak.best, claimed);
    const have = new Set(rows.map((r) => r.achievementId));
    const fresh = ACHIEVEMENTS.filter((a) => !have.has(a.id) && a.value(stats) >= a.target).map(
      (a) => a.id,
    );
    const unlocked = fresh.length ? await quests.unlock(accountId, fresh) : rows;
    return { stats, streak, unlocked, fresh };
  }

  /**
   * Claims a Sepolia badge mint (pending) for one achievement: from none, failed or a `local`
   * record (it never went on chain), or a pending mint gone stale. False when another mint holds it.
   */
  private claimSepoliaBadge(account: AccountRow & { evmAddress: string }, achievementId: string) {
    const { quests } = this.deps.repos;
    return quests.startBadge(account.id, achievementId, account.evmAddress, `${SEPOLIA_TOKEN_PREFIX}${zamaBadgeId(achievementId)}`, {
      from: ['none', 'failed', 'local'],
      stalePendingBefore: new Date(quests.now() - STALE_BADGE_MINT_MS),
    });
  }

  /**
   * Mints a claimed badge on Sepolia with the stat encrypted server-side (through the operator
   * queue), and records the outcome. A mint already on chain (an earlier attempt whose answer was
   * lost) counts as minted. Throws 502 `mint_failed` after recording `failed`.
   */
  private async sendSepoliaBadge(account: AccountRow & { evmAddress: string }, def: AchievementDef, stats: AchievementStats) {
    const zama = this.deps.zamaBadges!;
    const { quests } = this.deps.repos;
    const onChain = () => zama.hasBadge(account.evmAddress, def.id).catch(() => false);
    try {
      const txHash = (await onChain()) ? null : await zama.mint({ player: account.evmAddress, achievementId: def.id, stat: achievementStat(def, stats) });
      return await quests.finishBadge(account.id, def.id, 'minted', txHash);
    } catch {
      if (await onChain()) return quests.finishBadge(account.id, def.id, 'minted', null);
      await quests.finishBadge(account.id, def.id, 'failed');
      throw new ApiError(502, 'mint_failed', 'minting the badge on Sepolia failed, try again');
    }
  }

  @Get('achievements')
  async achievements(@CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const synced = await this.syncAchievements(account.id);
    const { stats, streak } = synced;
    let unlocked = synced.unlocked;
    // Zama: a newly unlocked achievement goes straight to the linked EVM address as a badge. The
    // claim is recorded before answering (the list shows it pending); the chain part runs after.
    const evmAccount = withEvm(account);
    if (this.deps.zamaBadges && evmAccount && synced.fresh.length) {
      const claimed: AchievementDef[] = [];
      for (const id of synced.fresh) {
        const def = achievementById(id);
        if (def && (await this.claimSepoliaBadge(evmAccount, id))) claimed.push(def);
      }
      for (const def of claimed) void this.sendSepoliaBadge(evmAccount, def, stats).catch(() => {});
      if (claimed.length) unlocked = await this.deps.repos.quests.achievements(account.id);
    }
    return {
      streak,
      achievements: ACHIEVEMENTS.map((a) => {
        const row = unlocked.find((r) => r.achievementId === a.id);
        const item = a.cosmetic ? cosmeticById(a.cosmetic) : undefined;
        return {
          id: a.id,
          title: a.title,
          detail: a.detail,
          target: a.target,
          progress: Math.min(a.target, a.value(stats)),
          unlocked: !!row,
          unlockedAt: iso(row?.unlockedAt),
          cosmetic: item ? { id: item.id, name: item.name } : null,
          badge: badgeView(row),
        };
      }),
    };
  }

  /**
   * Mints the achievement as a soulbound badge. With Zama on: SkirmBadges on Sepolia, to the linked
   * EVM address (422 `evm_link_required` without one), the stat encrypted server-side; it waits for
   * the transaction. Otherwise the legacy `badges` contract (ops key; a no-op locally, status
   * `local`). Once per player and achievement: a minted badge is returned as is.
   */
  @Post('achievements/:id/badge')
  @HttpCode(200)
  async mintBadge(@Param('id') id: string, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const def = achievementById(id);
    if (!def) throw notFound('achievement');
    if (this.deps.zamaBadges) return this.mintSepoliaBadge(account, def);
    const badges = this.deps.near.badges;
    if (badges.kind === 'near' && !account.nearAccountId)
      throw new ApiError(422, 'near_account_required', 'link a NEAR account to mint a badge');
    const { unlocked } = await this.syncAchievements(account.id);
    const row = unlocked.find((r) => r.achievementId === id);
    if (!row) throw new ApiError(409, 'not_unlocked', 'unlock the achievement first');
    if (row.badgeStatus === 'minted' || row.badgeStatus === 'local') return { badge: badgeView(row) };

    const owner = account.nearAccountId ?? account.id;
    const tokenId = badgeTokenId(id, account.id);
    if (!(await this.deps.repos.quests.startBadge(account.id, id, owner, tokenId)))
      throw new ApiError(409, 'mint_in_progress', 'this badge is being minted, try again shortly');
    try {
      const res = await badges.mint({
        accountId: account.id,
        achievementId: id,
        receiverId: owner,
        title: def.title,
        detail: def.detail,
        unlockedAtMs: row.unlockedAt.getTime(),
      });
      const done = await this.deps.repos.quests.finishBadge(
        account.id,
        id,
        res.status === 'local' ? 'local' : 'minted',
        res.txHash ?? null,
      );
      return { badge: badgeView(done) };
    } catch {
      await this.deps.repos.quests.finishBadge(account.id, id, 'failed');
      throw new ApiError(502, 'mint_failed', 'minting the badge on NEAR failed, try again');
    }
  }

  private async mintSepoliaBadge(account: AccountRow, def: AchievementDef) {
    const evmAccount = withEvm(account);
    if (!evmAccount) throw new ApiError(422, 'evm_link_required', 'link an EVM address to mint a badge on Sepolia');
    const { unlocked, stats } = await this.syncAchievements(account.id);
    const row = unlocked.find((r) => r.achievementId === def.id);
    if (!row) throw new ApiError(409, 'not_unlocked', 'unlock the achievement first');
    if (row.badgeStatus === 'minted') return { badge: badgeView(row) };
    if (!(await this.claimSepoliaBadge(evmAccount, def.id)))
      throw new ApiError(409, 'mint_in_progress', 'this badge is being minted, try again shortly');
    return { badge: badgeView(await this.sendSepoliaBadge(evmAccount, def, stats)) };
  }
}

/** The account when it has linked an EVM address (badges on Sepolia go there), else null. */
function withEvm(account: AccountRow): (AccountRow & { evmAddress: string }) | null {
  return account.evmAddress ? (account as AccountRow & { evmAddress: string }) : null;
}
