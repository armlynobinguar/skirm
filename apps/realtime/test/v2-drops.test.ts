// Earned cosmetic drops (Zama, CosmeticDrops on Sepolia) with the chain mocked: a ranked win that
// reaches a milestone grants the winner one drop to their linked address, once per milestone.
import type { DropGranter } from '@skirm/server';
import { dropIdFor } from '@skirm/server';
import { afterEach, describe, expect, it } from 'vitest';
import { RealtimeHub } from '../src/hub';
import { CosmeticDropSync, type DropSyncOptions } from '../src/v2/drops';
import { FakeSocket, makeDeps, type TestDeps } from './helpers';

const FAST_V2 = { acceptMs: 500, lockMs: 400, tickMs: 1, actionMs: 200, planMs: 200 };
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const EVM_A = '0x000000000000000000000000000000000000a11c';
const EVM_B = '0x000000000000000000000000000000000000b0b0';

/** An in-memory CosmeticDrops: records grants; `fail` makes the next N grants throw. */
function fakeGranter(opts: { fail?: number } = {}) {
  const granted = new Map<string, string>();
  const calls: string[] = [];
  let fail = opts.fail ?? 0;
  const g: DropGranter & { calls: string[]; granted: Map<string, string> } = {
    calls,
    granted,
    async exists(id) {
      return granted.has(id);
    },
    async grant(id, player) {
      calls.push(`grant ${id} ${player}`);
      if (fail > 0) {
        fail--;
        throw new Error('rpc down');
      }
      granted.set(id, player);
      return '0xg';
    },
  };
  return g;
}

const opts = (over: Partial<DropSyncOptions> = {}): DropSyncOptions => ({
  retryMs: [1, 1],
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  ...over,
});

/** Accounts with a fixed win count and link (the sync only reads these two). */
const accounts = (rows: Record<string, { wins: number; evmAddress: string | null }>) =>
  ({ accounts: { get: async (id: string) => rows[id] } }) as unknown as ConstructorParameters<typeof CosmeticDropSync>[1];

describe('CosmeticDropSync.afterRankedWin', () => {
  it('grants a drop on the 5th and 10th win to the linked address, keyed by account and milestone', async () => {
    const g = fakeGranter();
    const rows = { acc_a: { wins: 5, evmAddress: EVM_A } };
    const sync = new CosmeticDropSync(g, accounts(rows), silent, opts());
    await sync.afterRankedWin('m1', 'acc_a');
    rows.acc_a.wins = 10;
    await sync.afterRankedWin('m2', 'acc_a');
    expect(g.calls).toEqual([`grant ${dropIdFor('acc_a', 5)} ${EVM_A}`, `grant ${dropIdFor('acc_a', 10)} ${EVM_A}`]);
  });

  it('grants nothing off a milestone, without a linked address, or twice for one milestone', async () => {
    const g = fakeGranter();
    const rows = { a: { wins: 4, evmAddress: EVM_A }, b: { wins: 5, evmAddress: null }, c: { wins: 0, evmAddress: EVM_B } };
    const sync = new CosmeticDropSync(g, accounts(rows), silent, opts());
    for (const id of ['a', 'b', 'c', 'nobody']) await sync.afterRankedWin('m', id);
    expect(g.calls).toEqual([]);
    rows.a.wins = 5;
    await sync.afterRankedWin('m', 'a');
    await sync.afterRankedWin('m', 'a');
    expect(g.calls).toHaveLength(1);
  });

  it('retries a failed grant, then gives up quietly', async () => {
    const g = fakeGranter({ fail: 1 });
    const warns: string[] = [];
    const log = { ...silent, warn: (m: string) => warns.push(m) };
    const rows = { a: { wins: 5, evmAddress: EVM_A } };
    await new CosmeticDropSync(g, accounts(rows), log, opts()).afterRankedWin('m', 'a');
    expect(g.granted.size).toBe(1);
    expect(warns[0]).toContain('retrying');

    const down = fakeGranter({ fail: 9 });
    await expect(new CosmeticDropSync(down, accounts(rows), silent, opts()).afterRankedWin('m', 'a')).resolves.toBeUndefined();
    expect(down.calls).toHaveLength(3);
  });

  it('stops retrying on shutdown', async () => {
    const g = fakeGranter({ fail: 9 });
    const sync = new CosmeticDropSync(g, accounts({ a: { wins: 5, evmAddress: EVM_A } }), silent, opts({ retryMs: [60_000] }));
    const run = sync.afterRankedWin('m', 'a');
    await new Promise((r) => setTimeout(r, 10));
    sync.stop();
    await run;
    expect(g.calls).toHaveLength(1);
  });
});

async function player(hub: RealtimeHub, deps: TestDeps, handle: string, evm: string) {
  const sock = new FakeSocket();
  const c = hub.connect(sock);
  await hub.message(c, JSON.stringify({ type: 'auth', devUser: handle }));
  const acc = (await deps.repos.accounts.byHandle(handle))!;
  await deps.repos.ledger.topUp({ accountId: acc.id, credits: 2000 });
  await deps.repos.accounts.linkEvmAddress(acc.id, evm);
  const agents = await deps.repos.agents.listByOwner(acc.id);
  const send = (m: unknown) => hub.message(c, JSON.stringify(m));
  return { acc, agents, send, inbox: sock.inbox };
}

describe('cosmetic drops over the hub', () => {
  let hub: RealtimeHub | undefined;
  afterEach(async () => {
    await hub?.close();
    hub = undefined;
  });

  async function playRanked(g: DropGranter, ranked: boolean) {
    const deps = await makeDeps({ v2Timing: FAST_V2, cosmeticDrops: g });
    // A first ranked win counts as the 5th here, so the test reaches a milestone in one match.
    const get = deps.repos.accounts.get.bind(deps.repos.accounts);
    deps.repos.accounts.get = async (id: string) => {
      const r = await get(id);
      return r ? { ...r, wins: r.wins * 5 } : r;
    };
    hub = new RealtimeHub(deps);
    const ana = await player(hub, deps, 'ana', EVM_A);
    const ben = await player(hub, deps, 'ben', EVM_B);
    const extra = ranked ? {} : { mapId: 'copper-hollow' };
    await ana.send({ type: 'v2_queue', crew: [{ agentId: ana.agents[0]!.id, tier: 'standard' }], ranked, ...extra });
    await ben.send({ type: 'v2_queue', crew: [{ agentId: ben.agents[0]!.id, tier: 'standard' }], ranked, ...extra });
    const found = await ana.inbox.next('v2_found');
    await ana.send({ type: 'v2_accept', matchId: found.matchId });
    await ben.send({ type: 'v2_accept', matchId: found.matchId });
    await ana.inbox.next('v2_lockin');
    await ana.send({ type: 'v2_lock_in', matchId: found.matchId, tiers: ['standard'] });
    await ben.send({ type: 'v2_lock_in', matchId: found.matchId, tiers: ['standard'] });
    const end = await ana.inbox.next('v2_end', () => true, 30_000);
    await hub.close();
    hub = undefined;
    return { end, ana, ben, get };
  }

  it('grants the ranked winner a drop at the milestone, and nothing to the loser', async () => {
    const g = fakeGranter();
    const { end, ana, ben, get } = await playRanked(g, true);
    if (end.result?.winner !== 'A' && end.result?.winner !== 'B') {
      expect(g.calls).toEqual([]);
      return;
    }
    // The winner is the one whose (real) ranked win count moved.
    const winner = (await get(ana.acc.id))!.wins === 1 ? { acc: ana.acc, evm: EVM_A } : { acc: ben.acc, evm: EVM_B };
    expect(g.calls).toEqual([`grant ${dropIdFor(winner.acc.id, 5)} ${winner.evm}`]);
  });

  it('grants nothing for a casual match', async () => {
    const g = fakeGranter();
    await playRanked(g, false);
    expect(g.calls).toEqual([]);
  });
});
