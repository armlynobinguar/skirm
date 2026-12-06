// Sealed community votes: the weekly poll pass over real repos (PGlite) and a fake SealedPolls operator.
import type { ChainPoll, PollOperator } from '@skirm/server';
import { describe, expect, it } from 'vitest';
import { pollsIntervalMs, processPollTick, topSkillLabels } from '../src/poll-processor';
import { setup, type Ctx } from './helpers';

const NOW = Date.parse('2026-12-01T10:00:00Z'); // ISO week 2026-W49

async function publicSkill(c: Ctx, handle: string, name: string) {
  const { account } = await c.repos.accounts.getOrCreate({ handle }, c.vault);
  const v = await c.repos.skills.create(account.id, { name, requiresActions: ['place_block'], handlesTags: [], royaltyBps: 500 }, await c.vault.encryptSkill(`${name} text`));
  await c.repos.skills.markMinted(v.id, 1, `${v.id}:1`);
  return { account, v };
}

function fakeOperator(): { op: PollOperator; created: unknown[][] } {
  const created: unknown[][] = [];
  const none: ChainPoll = { status: 'none', endTime: 0, voters: 0, title: '', labels: [], results: [] };
  return {
    created,
    op: {
      address: '0x00000000000000000000000000000000000000ee',
      read: async () => none,
      create: async (id, title, labels, endTime) => {
        created.push([id, title, labels, endTime]);
        return '0xcreate';
      },
      close: async () => '0xclose',
      finalize: async () => ({ txHash: '0xfinalize', results: [] }),
    },
  };
}

describe('weekly poll', () => {
  it('reads the interval with a floor', () => {
    expect(pollsIntervalMs({})).toBe(300_000);
    expect(pollsIntervalMs({ ZAMA_POLLS_INTERVAL_MS: '60000' })).toBe(60_000);
    expect(pollsIntervalMs({ ZAMA_POLLS_INTERVAL_MS: '10' })).toBe(300_000);
  });

  it('takes one option per public skill (its newest version), names told apart by writer, at most 8', async () => {
    const c = await setup();
    const { account, v } = await publicSkill(c, 'ana', 'Gap Sealer');
    // A newer public version of the same skill counts once, under its new name.
    const v2 = await c.repos.skills.createVersion(v.id, account.id, { name: 'Gap Sealer II', requiresActions: ['place_block'], handlesTags: [], royaltyBps: 500 }, await c.vault.encryptSkill('v2'));
    await c.repos.skills.markMinted(v.id, v2.version, `${v.id}:2`);
    await publicSkill(c, 'ben', 'Flank Watch');
    await publicSkill(c, 'cy', 'Flank Watch');
    const labels = await topSkillLabels(c.repos);
    expect(labels).toHaveLength(3);
    expect(labels).toContain('Gap Sealer II');
    expect(labels).not.toContain('Gap Sealer');
    expect(labels.filter((l) => l.startsWith('Flank Watch')).sort()).toEqual(['Flank Watch · @ben', 'Flank Watch · @cy']);

    for (let i = 0; i < 8; i++) await publicSkill(c, `w${i}`, `Skill ${i}`);
    expect(await topSkillLabels(c.repos)).toHaveLength(8);
  });

  it("opens this week's Skill of the week with the top skills as options", async () => {
    const c = await setup({ clock: { now: () => NOW, sleep: async () => undefined } });
    await publicSkill(c, 'ana', 'Gap Sealer');
    await publicSkill(c, 'ben', 'Flank Watch');
    const { op, created } = fakeOperator();
    const out = await processPollTick(c.deps, op);
    expect(out).toMatchObject({ week: '2026-W49', created: '0xcreate' });
    const [, title, labels, endTime] = created[0] as [string, string, string[], number];
    expect(title).toBe('Skill of the week');
    expect([...labels].sort()).toEqual(['Flank Watch', 'Gap Sealer']);
    expect(endTime).toBe(Date.parse('2026-12-07T00:00:00Z') / 1000);
  });

  it('logs and carries on when the chain fails', async () => {
    const c = await setup({ clock: { now: () => NOW, sleep: async () => undefined } });
    const { op } = fakeOperator();
    const broken: PollOperator = { ...op, read: async () => Promise.reject(new Error('rpc down')) };
    expect(await processPollTick(c.deps, broken)).toBeNull();
    expect(c.logger.lines.some((l) => l.level === 'warn' && l.msg === 'poll pass failed')).toBe(true);
  });
});
