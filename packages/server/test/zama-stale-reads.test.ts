// The operators against a lagging RPC: a node behind the operator's last transaction answers
// "header not found" to a read pinned to that block, and a gas estimate on it reverts with the
// contract's WrongStatus / NoTierPending. Each flow waits it out instead of failing.
import {
  BenchmarkSeedsAbi,
  ConfidentialSkirmCreditsAbi,
  FogSkirmAbi,
  MatchPredictionsAbi,
  PrivateLadderAbi,
  SkillAuctionAbi,
  SkirmMatchAbi,
} from '@skirm/fhevm/generated';
import { STALE_REVERTS } from '@skirm/shared';
import { Interface } from 'ethers';
import { describe, expect, it } from 'vitest';
import { ContractBenchmarkSeeder, type SeedsContract } from '../src/zama/benchmark-seeds';
import { sendFresh } from '../src/zama/operator-queue';
import { ContractPredictionOperator, type PredictionsContract } from '../src/zama/predictions';
import { ContractLadderOperator, type LadderContract } from '../src/zama/private-ladder';
import { ContractMatchSettler } from '../src/zama/settlement';

const HA = '0x' + 'a'.repeat(64);
const HB = '0x' + 'b'.repeat(64);
const P1 = '0x0000000000000000000000000000000000000001';
const P2 = '0x0000000000000000000000000000000000000002';

/** What ethers throws when eth_estimateGas reverts with a custom error (left as raw data). */
const revert = (name: keyof typeof STALE_REVERTS) =>
  Object.assign(new Error('execution reverted (unknown custom error)'), { code: 'CALL_EXCEPTION', data: `${STALE_REVERTS[name]}${'0'.repeat(64)}` });
const headerNotFound = () => new Error('could not coalesce error (error={ "code": -32000, "message": "header not found" })');

/** A transaction landing in `block`, or one whose estimate reverts on a node that lags. */
function chain() {
  let block = 100;
  const sent: string[] = [];
  const stale = new Map<string, number>();
  const tx = async (name: string) => {
    const left = stale.get(name) ?? 0;
    if (left > 0) {
      stale.set(name, left - 1);
      throw name === 'revealTier' ? revert('NoTierPending') : revert('WrongStatus');
    }
    sent.push(name);
    const b = ++block;
    return { hash: `0x${name}`, wait: async () => ({ blockNumber: b }) };
  };
  return { tx, sent, stale, block: () => block };
}

describe('stale-state revert selectors', () => {
  it('match the custom errors in the deployed ABIs', () => {
    const errors = new Map<string, string>();
    for (const abi of [BenchmarkSeedsAbi, ConfidentialSkirmCreditsAbi, FogSkirmAbi, MatchPredictionsAbi, PrivateLadderAbi, SkillAuctionAbi, SkirmMatchAbi]) {
      new Interface(abi as never).forEachError((e) => errors.set(e.name, e.selector));
    }
    for (const [name, selector] of Object.entries(STALE_REVERTS)) expect(errors.get(name), name).toBe(selector);
  });
});

describe('sendFresh', () => {
  it('re-sends after a stale estimate, notes the block, and gives up after the cap', async () => {
    const c = chain();
    c.stale.set('close', 1);
    const floor = { block: 0, note: (r: unknown) => ((floor.block = (r as { blockNumber: number }).blockNumber), floor.block) };
    expect(await sendFresh(() => c.tx('close'), floor as never, { sleep: async () => {} })).toEqual({ hash: '0xclose', block: 101 });
    expect(floor.block).toBe(101);

    c.stale.set('resolve', 99);
    await expect(sendFresh(() => c.tx('resolve'), undefined, { sleep: async () => {}, tries: 3 })).rejects.toMatchObject({ code: 'CALL_EXCEPTION' });
    expect(c.stale.get('resolve')).toBe(96);
  });
});

describe('prediction market: close → revealTotals → resolve', () => {
  it('reads the totals at the close’s block and retries the revealTotals estimate that still saw Open', async () => {
    const c = chain();
    const tags: (number | undefined)[] = [];
    const contract: PredictionsContract = {
      getMarket: async () => ({ closesAt: 100n, status: 2n, winner: 255n, predictors: 2n, totalA: 0n, totalB: 0n }),
      totalHandles: async (_k, tag) => {
        tags.push(tag);
        // The first node asked for the close's block has not got it yet.
        if (tags.length === 1) throw headerNotFound();
        return [HA, HB];
      },
      openMarket: () => c.tx('openMarket'),
      close: () => c.tx('close'),
      revealTotals: () => c.tx('revealTotals'),
      resolve: () => c.tx('resolve'),
    };
    const op = new ContractPredictionOperator(contract, async () => ({
      publicDecrypt: async (h: string[]) => ({ clearValues: { [h[0]!]: 4n, [h[1]!]: 2n }, abiEncodedClearValues: '0xc', decryptionProof: '0xp' }),
    }));
    await op.close('mat_1');
    expect(op.floor.block).toBe(101);
    c.stale.set('revealTotals', 1);
    const r = await op.revealTotals('mat_1');
    expect(r).toEqual({ txHash: '0xrevealTotals', totalA: 4n, totalB: 2n });
    expect(tags).toEqual([101, 101]);
    c.stale.set('resolve', 1);
    expect(await op.resolve('mat_1', 'A')).toBe('0xresolve');
    expect(c.sent).toEqual(['close', 'revealTotals', 'resolve']);
  });
});

describe('private ladder: report → revealTier', () => {
  it('reads the tier handle at the report’s block (not the old tier’s) and retries NoTierPending', async () => {
    const c = chain();
    const OLD = '0x' + 'c'.repeat(64);
    const NEW = '0x' + 'd'.repeat(64);
    const asked: string[][] = [];
    const contract: LadderContract = {
      playerOf: async (_a, tag) => ({ registered: true, tier: 2n, tierPending: tag !== undefined, matches: 1n }),
      reported: async () => false,
      // Unpinned reads come from a node behind the report: the previous tier's handle.
      tierHandle: async (_a, tag) => (tag !== undefined && tag >= 101 ? NEW : OLD),
      closeCheck: async () => HA,
      report: () => c.tx('report'),
      revealTier: () => c.tx('revealTier'),
      isCloseMatch: () => c.tx('isCloseMatch'),
    };
    const op = new ContractLadderOperator(P2, contract, { address: P2, signTypedData: async () => '0x' }, async () => ({
      generateKeypair: () => ({ publicKey: '', privateKey: '' }),
      createEIP712: () => ({ domain: {}, types: { UserDecryptRequestVerification: [] }, message: {} }),
      userDecrypt: async () => ({}),
      publicDecrypt: async (h: string[]) => (asked.push(h), { clearValues: { [h[0]!]: 3n }, abiEncodedClearValues: '0xc', decryptionProof: '0xp' }),
    }));
    await op.report('mat_1', P1, P2, 'A');
    expect((await op.player(P1, op.floor.block)).tierPending).toBe(true);
    c.stale.set('revealTier', 1);
    expect(await op.revealTier(P1)).toBe(3);
    expect(asked).toEqual([[NEW]]);
    expect(c.sent).toEqual(['report', 'revealTier']);
  });
});

describe('sealed match settlement', () => {
  it('retries a settle estimate that a node behind the reveal rejected with WrongStatus', async () => {
    const c = chain();
    c.stale.set('settle', 1);
    const settler = new ContractMatchSettler({ getMatch: async () => ({ status: 4n }), settle: () => c.tx('settle') });
    expect(await settler.settle('m-1', 'A', 'ab'.repeat(32))).toEqual({ status: 'settled', txHash: '0xsettle' });
  });
});

describe('benchmark seeds: commit → read → publish → finalize', () => {
  it('reads the commit at its block and retries the finalize that still saw Committed', async () => {
    const c = chain();
    const tags: (number | undefined)[] = [];
    let committedAt = 0;
    const contract: SeedsContract = {
      getBenchmark: async (_r, tag) => {
        tags.push(tag);
        const committed = tag !== undefined && tag >= committedAt && committedAt > 0;
        return { promptHash: `0x${'cd'.repeat(32)}`, status: committed ? 1n : 0n, forced: false, scoreBps: 0n, resultsHash: `0x${'0'.repeat(64)}`, seed: 0n };
      },
      seedHandle: async (_r, tag) => (tag !== undefined && tag >= committedAt && committedAt > 0 ? HA : `0x${'0'.repeat(64)}`),
      commit: async () => {
        const t = await c.tx('commit');
        committedAt = c.block();
        return t;
      },
      publish: () => c.tx('publish'),
      finalize: () => c.tx('finalize'),
    };
    const seeder = new ContractBenchmarkSeeder(P1, contract, { address: P1, signTypedData: async () => '0x' }, async () => ({
      generateKeypair: () => ({ publicKey: '', privateKey: '' }),
      createEIP712: () => ({ domain: {}, types: { UserDecryptRequestVerification: [] }, message: {} }),
      userDecrypt: async () => ({}),
      publicDecrypt: async (h: string[]) => ({ clearValues: { [h[0]!]: 9n }, abiEncodedClearValues: '0xc', decryptionProof: '0xp' }),
    }));
    const ref = `0x${'1'.repeat(64)}`;
    await seeder.commit(ref, 'cd'.repeat(32));
    // A plain read here hit a node that still said "none" and stopped the worker.
    expect((await seeder.read(ref)).status).toBe('none');
    const b = await seeder.read(ref, seeder.floor.block);
    expect([b.status, b.seedHandle]).toEqual(['committed', HA]);
    c.stale.set('finalize', 1);
    expect(await seeder.finalize(ref, HA)).toEqual({ txHash: '0xfinalize', seed: 9n });
  });
});
