// Reads that must reflect a transaction this tab just sent, through an RPC that may lag a block.
// Thin wrappers over @skirm/shared's chain-read helpers that show "Waiting for the network…" in the
// progress panel while they wait (see steps.ts), instead of failing on the first stale answer.
import {
  readAtBlock,
  retryStale,
  waitForChain,
  waitForHandles,
  type BlockRead,
  type StaleOptions,
  type WaitOptions,
} from '@skirm/shared';
import { trackNetworkWait } from './steps';

/** Reads until `ready` holds; with `minBlock` (a receipt's block) the first reads are pinned to it. */
export function waitForState<T>(read: BlockRead<T>, ready: (v: T) => boolean, o: WaitOptions = {}): Promise<T> {
  return trackNetworkWait((onWait) => waitForChain(read, ready, { onWait, ...o }));
}

/** One read that reflects at least block `minBlock` (a receipt's block); a plain read without it. */
export function readAfter<T>(read: BlockRead<T>, minBlock: number | undefined, o: WaitOptions = {}): Promise<T> {
  return trackNetworkWait((onWait) => readAtBlock(read, minBlock, { onWait, ...o }));
}

/** Reads FHE handles until none is zero (a lagging node still shows them unset). */
export function waitForSetHandles<H>(read: BlockRead<readonly H[]>, o: WaitOptions = {}): Promise<readonly H[]> {
  return trackNetworkWait((onWait) => waitForHandles(read, { onWait, ...o }));
}

/** A gas estimate or static call, run again while it reverts on stale state. */
export function estimateFresh<T>(fn: () => Promise<T>, o: StaleOptions = {}): Promise<T> {
  return trackNetworkWait((onWait) => retryStale(fn, { onWait, ...o }));
}
