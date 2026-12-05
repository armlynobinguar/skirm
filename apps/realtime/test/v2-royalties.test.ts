// Confidential skill royalties (Zama, SkillRoyalties on Sepolia) with the chain mocked: a ranked win
// accrues one batch per match for the winning crew's earning skills whose writers linked an address.
import { skillOwnership } from '@skirm/db';
import type { RoyaltyAccrual, RoyaltyOperator } from '@skirm/server';
import { afterEach, describe, expect, it } from 'vitest';
import { RealtimeHub } from '../src/hub';
import { SkillRoyaltySync } from '../src/v2/royalties';
import { FakeSocket, makeDeps, type TestDeps } from './helpers';

const FAST_V2 = { acceptMs: 500, lockMs: 400, tickMs: 1, actionMs: 200, planMs: 200 };
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const EVM_W = '0x000000000000000000000000000000000000cafe';

function fakeRoyalties(opts: { fail?: number } = {}) {
  const sent: { matchId: string; items: RoyaltyAccrual[] }[] = [];
  const done = new Set<string>();
  let fail = opts.fail ?? 0;
  const op: RoyaltyOperator & { sent: typeof sent } = {
    sent,
    async accrued(id) {
      return done.has(id);
    },
    async accrue(matchId, items) {
      if (fail-- > 0) throw new Error('rpc down');
      sent.push({ matchId, items: [...items] });
      done.add(matchId);
      return '0xaccrue';
    },
  };
  return op;
}

const syncOpts = { retryMs: [1, 1], setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) };

async function account(deps: TestDeps, handle: string, evm?: string) {
  const acc = (await deps.repos.accounts.getOrCreate({ handle }, deps.vault)).account;
  if (evm) await deps.repos.accounts.linkEvmAddress(acc.id, evm);
  return acc;
}

async function skill(deps: TestDeps, writerId: string, minted = true) {
  const s = await deps.repos.skills.create(writerId, { name: 'Left Lane', requiresActions: [], handlesTags: [], royaltyBps: 500 }, await deps.vault.encryptSkill('hold the left lane'));
  if (minted) await deps.repos.skills.markMinted(s.id, 1, `tok_${s.id}`);
  return { id: s.id, version: 1 };
}

describe('SkillRoyaltySync', () => {
  it('accrues minted skills of linked writers, once per version, at the sealed tier when sealed', async () => {
    const deps = await makeDeps();
    const cara = await account(deps, 'cara', EVM_W);
    const dan = await account(deps, 'dan');
    const ana = await account(deps, 'ana');
    const a = await skill(deps, cara.id);
    const draft = await skill(deps, cara.id, false);
    const unlinked = await skill(deps, dan.id);
    const own = await skill(deps, ana.id);
    const op = fakeRoyalties();
    const sync = new SkillRoyaltySync(op, deps.repos, silent, syncOpts);
    await sync.afterWin({ matchId: 'm1', winnerId: ana.id, skills: [a, a, draft, unlinked, own], sealed: true });
    expect(op.sent).toEqual([{ matchId: 'm1', items: [{ writer: EVM_W, skillId: a.id, version: 1, tier: 1 }] }]);
    // The same match again sends nothing.
    await sync.afterWin({ matchId: 'm1', winnerId: ana.id, skills: [a], sealed: false });
    expect(op.sent).toHaveLength(1);
  });

  it('sends nothing when no skill earns', async () => {
    const deps = await makeDeps();
    const dan = await account(deps, 'dan');
    const op = fakeRoyalties();
    await new SkillRoyaltySync(op, deps.repos, silent, syncOpts).afterWin({ matchId: 'm2', winnerId: 'acc_x', skills: [await skill(deps, dan.id)], sealed: false });
    expect(op.sent).toEqual([]);
  });

  it('retries a failed send, and gives up without throwing', async () => {
    const deps = await makeDeps();
    const cara = await account(deps, 'cara', EVM_W);
    const s = await skill(deps, cara.id);
    const flaky = fakeRoyalties({ fail: 1 });
    await new SkillRoyaltySync(flaky, deps.repos, silent, syncOpts).afterWin({ matchId: 'm3', winnerId: 'acc_x', skills: [s], sealed: false });
    expect(flaky.sent).toHaveLength(1);
    const down = fakeRoyalties({ fail: 9 });
    await expect(new SkillRoyaltySync(down, deps.repos, silent, syncOpts).afterWin({ matchId: 'm4', winnerId: 'acc_x', skills: [s], sealed: false })).resolves.toBeUndefined();
    expect(down.sent).toHaveLength(0);
  });
});

describe('skill royalties over the hub', () => {
  let hub: RealtimeHub | undefined;
  afterEach(async () => {
    await hub?.close();
    hub = undefined;
  });

  async function player(deps: TestDeps, handle: string, equip: { id: string; version: number }) {
    const sock = new FakeSocket();
    const c = hub!.connect(sock);
    await hub!.message(c, JSON.stringify({ type: 'auth', devUser: handle }));
    const acc = (await deps.repos.accounts.byHandle(handle))!;
    await deps.repos.ledger.topUp({ accountId: acc.id, credits: 2000 });
    const [agent] = await deps.repos.agents.listByOwner(acc.id);
    // Holds Cara's skill (as after a purchase or a won auction) and equips it.
    await deps.repos.db.insert(skillOwnership).values({ skillId: equip.id, version: equip.version, ownerId: acc.id });
    await deps.repos.agents.update(acc.id, agent!.id, { skills: [...agent!.skills.map((k) => ({ id: k.id, version: k.version })), equip] });
    const send = (m: unknown) => hub!.message(c, JSON.stringify(m));
    return { agent: agent!, send, inbox: sock.inbox };
  }

  async function play(ranked: boolean) {
    const op = fakeRoyalties();
    const deps = await makeDeps({ v2Timing: FAST_V2, skillRoyalties: op });
    hub = new RealtimeHub(deps);
    const cara = await account(deps, 'cara', EVM_W);
    const s = await skill(deps, cara.id);
    const ana = await player(deps, 'ana', s);
    const ben = await player(deps, 'ben', s);
    await ana.send({ type: 'v2_queue', crew: [{ agentId: ana.agent.id, tier: 'standard' }], ranked });
    await ben.send({ type: 'v2_queue', crew: [{ agentId: ben.agent.id, tier: 'standard' }], ranked });
    const found = await ana.inbox.next('v2_found');
    await ana.send({ type: 'v2_accept', matchId: found.matchId });
    await ben.send({ type: 'v2_accept', matchId: found.matchId });
    await ana.inbox.next('v2_lockin');
    await ana.send({ type: 'v2_lock_in', matchId: found.matchId, tiers: ['standard'] });
    await ben.send({ type: 'v2_lock_in', matchId: found.matchId, tiers: ['standard'] });
    const end = await ana.inbox.next('v2_end', () => true, 30_000);
    await hub.close();
    hub = undefined;
    return { op, found, end, skill: s };
  }

  it('accrues the winning crew’s skill to its writer after a ranked win', async () => {
    const { op, found, end, skill: s } = await play(true);
    if (!end.result || end.result.winner === 'draw') {
      expect(op.sent).toEqual([]);
      return;
    }
    expect(op.sent).toEqual([{ matchId: found.matchId, items: [{ writer: EVM_W, skillId: s.id, version: 1, tier: 0 }] }]);
  });

  it('accrues nothing for a casual match', async () => {
    const { op } = await play(false);
    expect(op.sent).toEqual([]);
  });
});
