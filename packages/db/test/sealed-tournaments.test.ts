// Sealed tournaments (Zama SealedTournament.sol): seats held by EVM addresses, no auto-start when
// full, the bracket built from the revealed on-chain seed, and unpaid entrants losing at once to
// paid ones.
import { sealedBracket } from '@skirm/shared';
import { describe, expect, it } from 'vitest';
import { setup, signUp, type Ctx } from './helpers';

const SETTINGS = { mapId: 'copper-hollow', difficulty: 'easy', talk: 'any' as const, crewSize: 2 };
const addr = (i: number) => `0x${(i + 1).toString(16).padStart(40, '0')}`;

async function sealedField(ctx: Ctx, size: 4 | 8) {
  const creator = await signUp(ctx, 'host');
  const t = await ctx.repos.tournaments.create({ creatorId: creator.id, name: 'Sealed', size, ...SETTINGS, prizePool: 0, join: true, sealed: true, entryFee: 25 });
  const players = [];
  for (let i = 0; i < size; i++) players.push(await signUp(ctx, `s${i}`));
  return { creator, t, players };
}

describe('sealed tournaments', () => {
  it('refuses a credits pool or an unsealed entry fee, and never seats the creator off chain', async () => {
    const ctx = await setup();
    const a = await signUp(ctx, 'a');
    await expect(
      ctx.repos.tournaments.create({ creatorId: a.id, name: 'x', size: 4, ...SETTINGS, prizePool: 10, join: false, sealed: true, entryFee: 5 }),
    ).rejects.toMatchObject({ code: 'sealed_prize_pool' });
    await expect(
      ctx.repos.tournaments.create({ creatorId: a.id, name: 'x', size: 4, ...SETTINGS, prizePool: 0, join: false, entryFee: 5 }),
    ).rejects.toMatchObject({ code: 'entry_fee_unsealed' });
    const t = await ctx.repos.tournaments.create({ creatorId: a.id, name: 'x', size: 4, ...SETTINGS, prizePool: 0, join: true, sealed: true, entryFee: 5 });
    const d = (await ctx.repos.tournaments.detail(t.id))!;
    expect(d).toMatchObject({ sealed: true, entryFee: 5, entrants: 0, chainSeed: null });
  });

  it('takes seats by address, waits for the seed when full, and starts in the on-chain bracket order', async () => {
    const ctx = await setup();
    const { t, players } = await sealedField(ctx, 4);
    await expect(ctx.repos.tournaments.join(t.id, players[0]!.id)).rejects.toMatchObject({ code: 'evm_link_required' });
    for (const [i, p] of players.entries()) await ctx.repos.tournaments.join(t.id, p.id, { evmAddress: addr(i).toUpperCase().replace('0X', '0x') });
    await expect(ctx.repos.tournaments.leave(t.id, players[0]!.id)).rejects.toMatchObject({ code: 'sealed_seat' });
    expect((await ctx.repos.tournaments.get(t.id))!.status).toBe('open');
    expect(await ctx.repos.tournaments.awaitingSeed()).toEqual([t.id]);

    const entrants = players.map((_, i) => addr(i));
    const seed = '987654321987654321';
    const row = await ctx.repos.tournaments.startSealed(t.id, { seed, seedTx: '0xabc', entrants, paid: entrants });
    expect(row.status).toBe('running');
    expect(await ctx.repos.tournaments.awaitingSeed()).toEqual([]);
    const d = (await ctx.repos.tournaments.detail(t.id))!;
    expect(d).toMatchObject({ chainSeed: seed, chainSeedTx: '0xabc' });
    const accountOf = (a: string) => players[entrants.indexOf(a)]!.id;
    const bracket = sealedBracket(seed, entrants);
    // First-round match k is bracket positions 2k (host) and 2k+1 (guest), as on chain.
    expect(d.matches.map((m) => [m.slot, m.hostId, m.guestId])).toEqual([
      [0, accountOf(bracket[0]!), accountOf(bracket[1]!)],
      [1, accountOf(bracket[2]!), accountOf(bracket[3]!)],
    ]);
    expect(d.entries.every((e) => e.paid === true)).toBe(true);
    // A second start is a no-op.
    expect((await ctx.repos.tournaments.startSealed(t.id, { seed: '1', seedTx: null, entrants, paid: entrants })).status).toBe('running');
    expect((await ctx.repos.tournaments.detail(t.id))!.chainSeed).toBe(seed);
  });

  it('refuses a second seat for one address and a seat the chain does not know', async () => {
    const ctx = await setup();
    const { t, players } = await sealedField(ctx, 4);
    await ctx.repos.tournaments.join(t.id, players[0]!.id, { evmAddress: addr(0) });
    await expect(ctx.repos.tournaments.join(t.id, players[1]!.id, { evmAddress: addr(0) })).rejects.toMatchObject({ code: 'seat_taken' });
    for (let i = 1; i < 4; i++) await ctx.repos.tournaments.join(t.id, players[i]!.id, { evmAddress: addr(i) });
    const wrong = [addr(0), addr(1), addr(2), addr(9)];
    await expect(ctx.repos.tournaments.startSealed(t.id, { seed: '5', seedTx: null, entrants: wrong, paid: wrong })).rejects.toMatchObject({
      code: 'seat_mismatch',
    });
  });

  it('decides a paid entrant’s match against an unpaid one at once, and lets two unpaid ones play', async () => {
    const ctx = await setup();
    const { t, players } = await sealedField(ctx, 8);
    const entrants = players.map((_, i) => addr(i));
    for (const [i, p] of players.entries()) await ctx.repos.tournaments.join(t.id, p.id, { evmAddress: entrants[i]! });
    const seed = '42';
    const bracket = sealedBracket(seed, entrants);
    // Unpaid: both players of first-round match 0, and the guest of match 1.
    const unpaid = new Set([bracket[0]!, bracket[1]!, bracket[3]!]);
    await ctx.repos.tournaments.startSealed(t.id, { seed, seedTx: null, entrants, paid: entrants.filter((a) => !unpaid.has(a)) });
    const d = (await ctx.repos.tournaments.detail(t.id))!;
    const accountOf = (a: string) => players[entrants.indexOf(a)]!.id;
    const m = (round: number, slot: number) => d.matches.find((x) => x.round === round && x.slot === slot)!;
    expect(m(1, 0)).toMatchObject({ status: 'open', winnerId: null });
    expect(m(1, 1)).toMatchObject({ status: 'done', winnerId: accountOf(bracket[2]!) });
    expect(m(1, 2).status).toBe('open');
    expect(d.entries.find((e) => e.account.id === accountOf(bracket[3]!))).toMatchObject({ paid: false, place: 5 });
  });
});
