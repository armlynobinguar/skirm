// Agent rentals: offers, one-match passes from verified payments, using a pass, earn-back. And the
// agents' own counters, now written when a match against players ends.
import { describe, expect, it } from 'vitest';
import { RepoError } from '../src/index';
import { setup, signUp, type Ctx } from './helpers';

async function owners(ctx: Ctx) {
  const ana = await signUp(ctx, 'ana');
  const ben = await signUp(ctx, 'ben');
  const [anaAgent] = await ctx.repos.agents.listByOwner(ana.id);
  const [benAgent] = await ctx.repos.agents.listByOwner(ben.id);
  return { ana, ben, anaAgent: anaAgent!, benAgent: benAgent! };
}

const paid = (offerId: string, renterId: string, txHash: string) => ({
  offerId,
  renterId,
  priceYocto: '1000000000000000000000000',
  feeYocto: '50000000000000000000000',
  ownerProceedsYocto: '950000000000000000000000',
  txHash,
});

describe('agent rentals', () => {
  it('sets, replaces and ends an offer; only the owner may, and only above 0', async () => {
    const ctx = await setup();
    const { ana, ben, anaAgent } = await owners(ctx);
    const r = ctx.repos.rentals;
    const first = await r.setOffer(ana.id, anaAgent.id, '1000');
    expect(first).toMatchObject({ agentId: anaAgent.id, ownerId: ana.id, active: true });
    const second = await r.setOffer(ana.id, anaAgent.id, '2000');
    expect((await r.offerFor(anaAgent.id))!.id).toBe(second!.id);
    expect((await r.getOffer(first!.id))!.active).toBe(false);
    await expect(r.setOffer(ben.id, anaAgent.id, '5')).rejects.toBeInstanceOf(RepoError);
    await expect(r.setOffer(ana.id, anaAgent.id, '0')).rejects.toMatchObject({ code: 'invalid_price' });
    expect(await r.setOffer(ana.id, anaAgent.id, null)).toBeNull();
    expect(await r.offerFor(anaAgent.id)).toBeUndefined();
  });

  it('lists active offers cheapest first with the owner, leaving the viewer’s own out', async () => {
    const ctx = await setup();
    const { ana, ben, anaAgent, benAgent } = await owners(ctx);
    await ctx.repos.rentals.setOffer(ana.id, anaAgent.id, '300');
    await ctx.repos.rentals.setOffer(ben.id, benAgent.id, '100');
    const all = await ctx.repos.rentals.offers();
    expect(all.map((o) => [o.agentId, o.priceYocto, o.ownerHandle])).toEqual([
      [benAgent.id, '100', 'ben'],
      [anaAgent.id, '300', 'ana'],
    ]);
    expect((await ctx.repos.rentals.offers({ excludeOwner: ben.id })).map((o) => o.agentId)).toEqual([anaAgent.id]);
  });

  it('records a payment once, refuses the owner and a reused transaction, and pays earn-back', async () => {
    const ctx = await setup();
    const { ana, ben, anaAgent } = await owners(ctx);
    const offer = (await ctx.repos.rentals.setOffer(ana.id, anaAgent.id, '1000000000000000000000000'))!;
    const pass = await ctx.repos.rentals.record(paid(offer.id, ben.id, 'tx1'));
    expect(pass).toMatchObject({ agentId: anaAgent.id, ownerId: ana.id, renterId: ben.id, matchId: null });
    // The same transaction replayed by the same renter gives the same pass.
    expect((await ctx.repos.rentals.record(paid(offer.id, ben.id, 'tx1'))).id).toBe(pass.id);
    const cat = await signUp(ctx, 'cat');
    await expect(ctx.repos.rentals.record(paid(offer.id, cat.id, 'tx1'))).rejects.toMatchObject({ code: 'duplicate_tx' });
    await expect(ctx.repos.rentals.record(paid(offer.id, ana.id, 'tx2'))).rejects.toMatchObject({ code: 'own_agent' });
    expect(await ctx.repos.rentals.proceedsFor(ana.id)).toBe(950000000000000000000000n);
    expect(await ctx.repos.rentals.proceedsFor(ben.id)).toBe(0n);
  });

  it('uses one pass per agent per match, oldest first, and refuses a match without one', async () => {
    const ctx = await setup();
    const { ana, ben, anaAgent } = await owners(ctx);
    const offer = (await ctx.repos.rentals.setOffer(ana.id, anaAgent.id, '10'))!;
    const p1 = await ctx.repos.rentals.record(paid(offer.id, ben.id, 'tx1'));
    await ctx.repos.rentals.record(paid(offer.id, ben.id, 'tx2'));
    expect(await ctx.repos.rentals.rentable(ben.id, [anaAgent.id, 'agt_other'])).toEqual([anaAgent.id]);
    await ctx.repos.rentals.consume(ben.id, [anaAgent.id], 'mat_1');
    expect((await ctx.repos.rentals.byTx('tx1'))!).toMatchObject({ id: p1.id, matchId: 'mat_1' });
    expect(await ctx.repos.rentals.unusedPasses(ben.id)).toHaveLength(1);
    await ctx.repos.rentals.consume(ben.id, [anaAgent.id], 'mat_2');
    expect(await ctx.repos.rentals.rentable(ben.id, [anaAgent.id])).toEqual([]);
    await expect(ctx.repos.rentals.consume(ben.id, [anaAgent.id], 'mat_3')).rejects.toMatchObject({ code: 'no_rental' });
  });
});

describe("agents' own counters", () => {
  it('count ended matches against players, never practice or void ones', async () => {
    const ctx = await setup();
    const { ana, ben, anaAgent, benAgent } = await owners(ctx);
    const crew = (a: { id: string; name: string }) => [{ id: a.id, name: a.name, role: 'Runner', vision: 3, comms: 3, tier: 'standard' }];
    const crews = { A: crew(anaAgent), B: crew(benAgent) };
    const play = async (winner: 'A' | 'B' | 'draw' | null, practice = false) => {
      const m = await ctx.repos.v2Matches.create({ mapId: 'copper-hollow', ranked: false, practice, teamA: ana.id, teamB: ben.id, crews });
      await ctx.repos.v2Matches.finish(m.id, { winner, reason: winner ? 'goal' : 'declined' });
    };
    await play('A');
    await play('draw');
    await play('B');
    await play(null);
    await play('A', true);
    const [a] = await ctx.repos.agents.listByOwner(ana.id);
    const [b] = await ctx.repos.agents.listByOwner(ben.id);
    expect(a).toMatchObject({ matchesPlayed: 3, wins: 1, losses: 1, draws: 1 });
    expect(b).toMatchObject({ matchesPlayed: 3, wins: 1, losses: 1, draws: 1 });
  });
});

describe('sealed (Zama) rental offers', () => {
  const CONTRACT = '0x00000000000000000000000000000000000AbCdE';

  it('registers a chain offer as the agent’s active offer, idempotently, at a hidden price', async () => {
    const ctx = await setup();
    const { ana, ben, anaAgent, benAgent } = await owners(ctx);
    const r = ctx.repos.rentals;
    const near = (await r.setOffer(ana.id, anaAgent.id, '1000'))!;
    const sealed = await r.setSealedOffer({ ownerId: ana.id, agentId: anaAgent.id, contractAddress: CONTRACT, chainOfferId: '7' });
    expect(sealed).toMatchObject({ priceYocto: '0', contractAddress: CONTRACT.toLowerCase(), chainOfferId: '7', active: true });
    // It replaces the priced offer, and registering it again changes nothing.
    expect((await r.getOffer(near.id))!.active).toBe(false);
    expect((await r.setSealedOffer({ ownerId: ana.id, agentId: anaAgent.id, contractAddress: CONTRACT, chainOfferId: '7' })).id).toBe(sealed.id);
    expect((await r.offerByChain(CONTRACT, '7'))!.id).toBe(sealed.id);
    // Another agent or owner cannot claim the same chain offer; nobody registers another's agent.
    await expect(r.setSealedOffer({ ownerId: ben.id, agentId: benAgent.id, contractAddress: CONTRACT, chainOfferId: '7' })).rejects.toMatchObject({
      code: 'duplicate_offer',
    });
    await expect(r.setSealedOffer({ ownerId: ben.id, agentId: anaAgent.id, contractAddress: CONTRACT, chainOfferId: '8' })).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('lists sealed offers apart from priced ones, and records a pass at price 0', async () => {
    const ctx = await setup();
    const { ana, ben, anaAgent, benAgent } = await owners(ctx);
    const r = ctx.repos.rentals;
    await r.setOffer(ben.id, benAgent.id, '100');
    const sealed = await r.setSealedOffer({ ownerId: ana.id, agentId: anaAgent.id, contractAddress: CONTRACT, chainOfferId: '1' });
    expect((await r.offers()).map((o) => o.agentId)).toEqual([benAgent.id]);
    const listed = await r.offers({ sealedOn: CONTRACT, excludeOwner: ben.id });
    expect(listed.map((o) => [o.agentId, o.chainOfferId, o.priceYocto])).toEqual([[anaAgent.id, '1', '0']]);
    expect(await r.offers({ sealedOn: '0x0000000000000000000000000000000000000001' })).toEqual([]);

    const pass = await r.record({ offerId: sealed.id, renterId: ben.id, priceYocto: '0', feeYocto: '0', ownerProceedsYocto: '0', txHash: 'zama-rental:x:1' });
    expect(pass).toMatchObject({ agentId: anaAgent.id, renterId: ben.id, priceYocto: '0', matchId: null });
    expect(await r.rentable(ben.id, [anaAgent.id])).toEqual([anaAgent.id]);
    // A sealed rental adds nothing to the NEAR earn-back.
    expect(await r.proceedsFor(ana.id)).toBe(0n);
    // Ending the agent's offer ends the sealed one too.
    await r.setOffer(ana.id, anaAgent.id, null);
    expect((await r.getOffer(sealed.id))!.active).toBe(false);
  });
});
