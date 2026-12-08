// Sealed draft (Zama, SealedDraft on Sepolia) with the chain reader mocked: before the first ban lands
// a crew may ask for it, and the draft turns simultaneous: no turns, one window, no ban shown to the
// rival until both crews are in, then every ban lands together. A crew picking on chain is read back
// from the revealed draft (1-based pool indexes); a crew without a wallet sends v2_ban as usual and
// the server holds it. A crew that never comes in passes when the window ends. Over the hub:
// v2_draft_seal / v2_draft_revealed, refused when the server has no reader.
import { createGreedyBrain } from '@skirm/decision-engine/v2';
import { MAPS_V2, type AgentSpec, type Team } from '@skirm/engine/v2';
import type { SealedDraftReader, SealedDraftState, V2ServerMessage } from '@skirm/server';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../src/deps';
import { RealtimeHub } from '../src/hub';
import { parseClientMessage } from '../src/protocol';
import { realScheduler } from '../src/timing';
import { V2Match, type V2Credits, type V2Setup } from '../src/v2/match';
import { FakeSocket, makeDeps, type TestDeps } from './helpers';

const map = MAPS_V2.find((m) => m.id === 'copper-hollow')!;
const spec = (id: string, role: AgentSpec['role']): AgentSpec => ({ id, name: id.toUpperCase(), role, vision: 3, comms: 3, tier: 'standard' });
const FAST = { acceptMs: 60, draftStepMs: 2_000, sealedDraftMs: 300, lockMs: 60, tickMs: 1, actionMs: 40, planMs: 40, replanEvery: 25 };
const ANA_EVM = '0x00000000000000000000000000000000000000aa';
const BEN_EVM = '0x00000000000000000000000000000000000000bb';
const ZERO = `0x${'0'.repeat(40)}`;

const credits: V2Credits = { hold: async () => ({ ok: true }), charge: async () => {}, settle: async () => {}, release: async () => {} };

function setup(): V2Setup {
  return {
    matchId: 'mat_sealed_draft',
    map,
    ranked: false,
    draft: true,
    sides: {
      A: {
        accountId: 'acc_a',
        handle: 'ana',
        crew: [spec('wick', 'Builder'), spec('moss', 'Digger')],
        skills: [['Seal the left tunnel.'], ['Seal the left tunnel.', 'Dig the right wall.']],
        skillKeys: [[{ id: 'skl_seal', version: 1 }], [{ id: 'skl_seal', version: 1 }, { id: 'skl_dig', version: 2 }]],
        skillNames: [['Seal Tunnel'], ['Seal Tunnel', 'Wall Opener']],
      },
      B: {
        accountId: 'acc_b',
        handle: 'ben',
        crew: [spec('wren', 'Digger'), spec('kes', 'Runner')],
        skills: [['Rush the middle drop.'], ['Hold the gate.']],
        skillKeys: [[{ id: 'skl_rush', version: 1 }], [{ id: 'skl_gate', version: 1 }]],
        skillNames: [['Drop Rush'], ['Gate Hold']],
      },
    },
  };
}

/** A reader whose state the test sets; counts reads. */
function fakeReader(): SealedDraftReader & { state: SealedDraftState; reads: number } {
  return {
    state: { status: 'open', players: [ZERO, ZERO], picked: [false, false], poolSizes: [2, 2], picks: 1, deadline: 0, revealed: null },
    reads: 0,
    async read() {
      this.reads++;
      return this.state;
    },
  };
}

const revealedState = (a: number[], b: number[], over: Partial<SealedDraftState> = {}): SealedDraftState => ({
  status: 'revealed',
  players: [ANA_EVM, BEN_EVM],
  picked: [true, true],
  poolSizes: [2, 2],
  picks: 1,
  deadline: 0,
  revealed: [a, b],
  ...over,
});

/** A match whose players accept and lock in by themselves; `onDraft` sees every v2_draft a crew gets. */
function harness(reader: SealedDraftReader | null, onDraft?: (m: V2Match, team: Team, msg: Extract<V2ServerMessage, { type: 'v2_draft' }>) => void) {
  const inbox: Record<Team, V2ServerMessage[]> = { A: [], B: [] };
  const greedy = createGreedyBrain();
  const m: V2Match = new V2Match(setup(), {
    brains: { A: greedy, B: greedy },
    scheduler: realScheduler,
    timing: FAST,
    credits,
    ...(reader ? { sealedDraft: reader } : {}),
    send: (t, msg) => {
      inbox[t].push(msg);
      if (msg.type === 'v2_found') queueMicrotask(() => m.accept(t));
      if (msg.type === 'v2_draft' && onDraft) queueMicrotask(() => onDraft(m, t, msg));
      if (msg.type === 'v2_lockin' && !m['locked'].has(t)) queueMicrotask(() => m.lockIn(t, []));
    },
    log: silentLogger,
  });
  return { m, inbox };
}

const drafts = (msgs: V2ServerMessage[]) => msgs.flatMap((x) => (x.type === 'v2_draft' ? [x] : []));

describe('v2 sealed draft (match)', () => {
  it('turns the draft simultaneous and lands both on-chain bans together once revealed', async () => {
    const reader = fakeReader();
    let sealedAt = -1;
    const h = harness(reader, (m, team, msg) => {
      // Crew A asks for the sealed draft on its first step; B joins once it sees `sealed`.
      if (team === 'A' && msg.turn === 'A' && sealedAt < 0) {
        sealedAt = msg.step;
        expect(m.sealDraft('A', ANA_EVM.toUpperCase().replace('0X', '0x'))).toBe(true);
      }
      if (team === 'B' && msg.sealed && !msg.sealed.teams.includes('B') && !msg.bans.length) {
        expect(m.sealDraft('B', BEN_EVM)).toBe(true);
        // Both picked on chain and the reveal is finalized: A bans B's 2nd skill, B bans A's 1st.
        reader.state = revealedState([2], [1]);
        void m.readSealedDraft();
      }
    });
    const end = await h.m.play();
    expect(end.result).not.toBeNull();
    expect(sealedAt).toBe(0);

    const seen = drafts(h.inbox.A);
    // A's turn, then the sealed window (no turn, no ban shown), then the bans all at once.
    expect(seen[0]).toMatchObject({ turn: 'A', bans: [] });
    const open = seen.filter((d) => d.sealed && !d.bans.length);
    expect(open.length).toBeGreaterThan(0);
    for (const d of open) {
      expect(d.turn).toBeNull();
      expect(d.stepMs).toBeGreaterThan(0);
    }
    expect(open[0]!.sealed).toEqual({ teams: ['A'], poolSizes: [2, 2], picks: 1, in: [] });
    const last = seen.at(-1)!;
    expect(last.turn).toBeNull();
    expect(last.bans).toEqual([
      { team: 'A', step: 0, skillId: 'skl_gate', name: 'Gate Hold', sealed: true },
      { team: 'B', step: 1, skillId: 'skl_seal', name: 'Seal Tunnel', sealed: true },
    ]);
    // The bans hold: Seal Tunnel is off A's agents, Gate Hold off B's.
    expect(h.m.setup.sides.A.skillKeys).toEqual([[], [{ id: 'skl_dig', version: 2 }]]);
    expect(h.m.setup.sides.B.skillKeys).toEqual([[{ id: 'skl_rush', version: 1 }], []]);
    expect(h.m.debrief('B', end, { eloDelta: {}, registry: null }).draft!.bans).toEqual(last.bans);
    expect(reader.reads).toBeGreaterThanOrEqual(1);
  });

  it('holds an off-chain ban from the rival until the chain side is in, and never shows it early', async () => {
    const reader = fakeReader();
    const h = harness(reader, (m, team, msg) => {
      if (team === 'A' && msg.turn === 'A') expect(m.sealDraft('A', ANA_EVM)).toBe(true);
      if (team === 'B' && msg.sealed && !msg.sealed.in.includes('B') && !msg.bans.length) {
        // Ben has no wallet: he bans off chain, and cannot ban twice or ban something not in his pool.
        expect(m.ban('B', 'skl_nope')).toMatchObject({ ok: false, code: 'invalid_ban' });
        expect(m.ban('B', 'skl_dig')).toEqual({ ok: true });
        expect(m.ban('B', 'skl_seal')).toMatchObject({ ok: false, code: 'not_your_turn' });
        // Ana's tab cannot ban off chain once she sealed.
        expect(m.ban('A', 'skl_rush')).toMatchObject({ ok: false, code: 'not_your_turn' });
        setTimeout(() => {
          // Ben's ban is held, never on A's wire, while A's picks are not revealed.
          const wire = JSON.stringify(drafts(h.inbox.A));
          expect(wire).not.toContain('skl_dig"');
          expect(drafts(h.inbox.A).at(-1)!.sealed!.in).toEqual(['B']);
          reader.state = revealedState([1], [0], { players: [ANA_EVM, ZERO], picked: [true, false] });
          void m.readSealedDraft();
        }, 20);
      }
    });
    await h.m.play();
    expect(drafts(h.inbox.B).at(-1)!.bans).toEqual([
      { team: 'A', step: 0, skillId: 'skl_rush', name: 'Drop Rush', sealed: true },
      { team: 'B', step: 1, skillId: 'skl_dig', name: 'Wall Opener', sealed: true },
    ]);
  });

  it('passes a crew that never comes in when the window ends, after one last chain read', async () => {
    const reader = fakeReader();
    const h = harness(reader, (m, team, msg) => {
      if (team === 'A' && msg.turn === 'A') m.sealDraft('A', ANA_EVM);
    });
    // The chain deadline resolved it: only A picked; B never did.
    reader.state = { ...revealedState([2], [0]), players: [ANA_EVM, ZERO], picked: [true, false], status: 'open', revealed: null };
    const started = Date.now();
    const play = h.m.play();
    setTimeout(() => (reader.state = revealedState([2], [0], { players: [ANA_EVM, ZERO], picked: [true, false] })), 50);
    await play;
    expect(Date.now() - started).toBeGreaterThanOrEqual(FAST.sealedDraftMs);
    expect(drafts(h.inbox.A).at(-1)!.bans).toEqual([
      { team: 'A', step: 0, skillId: 'skl_gate', name: 'Gate Hold', sealed: true },
      { team: 'B', step: 1, skillId: null, name: null, sealed: true, timedOut: true },
    ]);
  });

  it('passes a sealing crew whose seat was taken by another address, or whose chain never revealed', async () => {
    const reader = fakeReader();
    reader.state = revealedState([1], [1], { players: ['0x00000000000000000000000000000000000000ee', BEN_EVM] });
    const h = harness(reader, (m, team, msg) => {
      if (team === 'A' && msg.turn === 'A') m.sealDraft('A', ANA_EVM);
      if (team === 'B' && msg.sealed && !msg.sealed.teams.includes('B') && !msg.bans.length) m.sealDraft('B', BEN_EVM);
    });
    await h.m.play();
    expect(drafts(h.inbox.A).at(-1)!.bans).toEqual([
      { team: 'A', step: 0, skillId: null, name: null, sealed: true, timedOut: true },
      { team: 'B', step: 1, skillId: 'skl_seal', name: 'Seal Tunnel', sealed: true },
    ]);

    const never = fakeReader();
    const h2 = harness(never, (m, team, msg) => {
      if (team === 'A' && msg.turn === 'A') m.sealDraft('A', ANA_EVM);
    });
    await h2.m.play();
    expect(drafts(h2.inbox.A).at(-1)!.bans.every((b) => b.skillId === null && b.timedOut)).toBe(true);
  });

  it('refuses a sealed draft once a ban has landed, or without a reader', async () => {
    const reader = fakeReader();
    const results: boolean[] = [];
    const h = harness(reader, (m, team, msg) => {
      if (team === 'A' && msg.turn === 'A') m.ban('A', 'skl_rush');
      if (team === 'B' && msg.turn === 'B') {
        // A's ban is on the wire already: sealing now would not stop a counter-pick.
        results.push(m.sealDraft('B', BEN_EVM));
        m.ban('B', null);
      }
    });
    await h.m.play();
    expect(results).toEqual([false]);
    expect(drafts(h.inbox.A).every((d) => !d.sealed)).toBe(true);

    const off = harness(null, (m, team, msg) => {
      if (team === 'A' && msg.turn === 'A' && !msg.bans.length) {
        results.push(m.sealDraft('A', ANA_EVM));
        m.ban('A', null);
      }
    });
    await off.m.play();
    expect(results).toEqual([false, false]);
  });
});

describe('v2 sealed draft (protocol)', () => {
  it('parses v2_draft_seal and v2_draft_revealed', () => {
    expect(parseClientMessage(JSON.stringify({ type: 'v2_draft_seal', matchId: 'mat_1', address: ANA_EVM.toUpperCase().replace('0X', '0x') }))).toEqual({
      ok: true,
      msg: { type: 'v2_draft_seal', matchId: 'mat_1', address: ANA_EVM },
    });
    expect(parseClientMessage(JSON.stringify({ type: 'v2_draft_seal', matchId: 'mat_1', address: 'nope' }))).toMatchObject({ ok: false, code: 'bad_message' });
    expect(parseClientMessage(JSON.stringify({ type: 'v2_draft_revealed', matchId: 'mat_1' }))).toEqual({ ok: true, msg: { type: 'v2_draft_revealed', matchId: 'mat_1' } });
    expect(parseClientMessage(JSON.stringify({ type: 'v2_draft_revealed', matchId: 'mat_1', extra: 1 }))).toMatchObject({ ok: false, code: 'bad_message' });
  });
});

describe('v2 sealed draft (hub)', () => {
  let hub: RealtimeHub | undefined;
  afterEach(async () => {
    await hub?.close();
  });

  async function player(deps: TestDeps, handle: string) {
    const sock = new FakeSocket();
    const c = hub!.connect(sock);
    await hub!.message(c, JSON.stringify({ type: 'auth', devUser: handle }));
    const acc = (await deps.repos.accounts.byHandle(handle))!;
    await deps.repos.ledger.topUp({ accountId: acc.id, credits: 2000 });
    const agents = await deps.repos.agents.listByOwner(acc.id);
    const send = (m: unknown) => hub!.message(c, JSON.stringify(m));
    return { acc, agents, send, inbox: sock.inbox };
  }

  async function drafting(deps: TestDeps) {
    hub = new RealtimeHub(deps);
    const ana = await player(deps, 'ana');
    const ben = await player(deps, 'ben');
    for (const p of [ana, ben]) await p.send({ type: 'v2_queue', crew: [{ agentId: p.agents[0]!.id, tier: 'standard' }], ranked: false, mapId: 'copper-hollow', draft: true });
    const found = await ana.inbox.next('v2_found');
    await ana.send({ type: 'v2_accept', matchId: found.matchId });
    await ben.send({ type: 'v2_accept', matchId: found.matchId });
    const first = await ana.inbox.next('v2_draft');
    return { ana, ben, matchId: found.matchId, first };
  }

  it('refuses v2_draft_seal when the server has no SealedDraft reader', async () => {
    const { ana, matchId } = await drafting(await makeDeps({ v2Timing: { ...FAST, acceptMs: 500 } }));
    await ana.send({ type: 'v2_draft_seal', matchId, address: ANA_EVM });
    expect(await ana.inbox.next('error')).toMatchObject({ code: 'zama_off' });
  });

  it('seals the draft for both crews and lands the bans once the reveal is read', async () => {
    const reader = fakeReader();
    const deps = await makeDeps({ v2Timing: { ...FAST, acceptMs: 500, sealedDraftMs: 10_000, lockMs: 200 }, sealedDrafts: reader });
    const { ana, ben, matchId, first } = await drafting(deps);
    expect(first.turn).toBe('A');

    // Revealed before sealing: refused.
    await ana.send({ type: 'v2_draft_revealed', matchId });
    expect(await ana.inbox.next('error')).toMatchObject({ code: 'not_sealing' });

    await ana.send({ type: 'v2_draft_seal', matchId, address: ANA_EVM });
    const sealed = await ben.inbox.next('v2_draft', (m) => !!m.sealed);
    expect(sealed.sealed).toMatchObject({ teams: ['A'], picks: 1, in: [] });
    expect(sealed.turn).toBeNull();
    await ben.send({ type: 'v2_draft_seal', matchId, address: BEN_EVM });
    await ana.inbox.next('v2_draft', (m) => m.sealed?.teams.length === 2);

    // Not revealed on chain yet: the server says so and the tab retries.
    await ana.send({ type: 'v2_draft_revealed', matchId });
    expect(await ana.inbox.next('error')).toMatchObject({ code: 'not_revealed' });

    const [anaPool, benPool] = [sealed.sealed!.poolSizes[0], sealed.sealed!.poolSizes[1]];
    reader.state = revealedState([anaPool ? 1 : 0], [benPool ? 1 : 0], { poolSizes: [anaPool, benPool] });
    await ben.send({ type: 'v2_draft_revealed', matchId });
    const done = await ana.inbox.next('v2_draft', (m) => m.bans.length === 2);
    expect(done.bans.map((b) => [b.team, b.sealed])).toEqual([
      ['A', true],
      ['B', true],
    ]);
    await ana.inbox.next('v2_lockin');
  });
});
