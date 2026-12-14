// Fog Skirm for spectators: read-only FogSkirm calls over the public Sepolia RPC (no wallet), the
// recent-games list and the pure "what is public right now" helpers the spectator and replay views
// are built from. A spectator never holds an ACL grant, so it can only ever see the game header, the
// KMS-verified round outcomes and, once the game is over and revealed, the replay.
import { FogSkirmAbi } from '@skirm/fhevm/generated';
import { FOG_MAX_ROUNDS, fogStart, fogTile, type FogSide } from '@skirm/shared';
import { Contract, type ContractRunner } from 'ethers';
import { zamaConfig } from '@/lib/zama/config';
import { fogAddress, fogApi, type FogApi, type FogGame } from './fog';
import type { FogTileContents } from './replay';

/** The calls a spectator needs: all reads. */
export interface FogWatchApi extends Pick<FogApi, 'read' | 'outcomes' | 'replay'> {
  /** The id the next created game gets (so the latest game is nextGameId - 1). */
  nextGameId(): Promise<bigint>;
}

/** FogSkirm reads over `runner` (a read-only JsonRpcProvider works: nothing is signed). */
export function fogWatchApi(runner: ContractRunner, address: string = fogAddress()): FogWatchApi {
  const api = fogApi(runner, address);
  const c = new Contract(address, FogSkirmAbi, runner);
  return {
    read: api.read,
    outcomes: api.outcomes,
    replay: api.replay,
    nextGameId: async () => BigInt((await c.getFunction('nextGameId')()) as bigint),
  };
}

/** The latest `limit` games, newest first (skips ids that read as `none`). */
export async function recentGames(
  api: Pick<FogWatchApi, 'read' | 'nextGameId'>,
  limit = 8,
): Promise<FogGame[]> {
  const next = await api.nextGameId();
  const ids: bigint[] = [];
  for (let id = next - 1n; id >= 1n && ids.length < limit; id--) ids.push(id);
  const games = await Promise.all(ids.map((id) => api.read(id)));
  return games.filter((g) => g.status !== 'none');
}

/** What a game in the list links to: watch it live, replay it, or nothing yet. */
export function gameLinks(g: Pick<FogGame, 'status' | 'revealed'>): {
  watch: boolean;
  replay: boolean;
} {
  return {
    watch:
      g.status === 'waiting' || g.status === 'playing' || (g.status === 'ended' && !g.revealed),
    replay: g.status === 'ended' && g.revealed,
  };
}

/**
 * The tiles a spectator may draw while the game is live: only the public start positions before
 * round 1 resolves. Every move after that is a ciphertext, so the board is sealed fog.
 */
export function spectatorContents(
  g: Pick<FogGame, 'status' | 'roundsPlayed'>,
): Map<number, FogTileContents> {
  const out = new Map<number, FogTileContents>();
  if (g.status !== 'playing' || g.roundsPlayed > 0) return out;
  for (const side of [0, 1] as const) {
    const tile = fogTile(fogStart(side));
    out.set(tile, { tile, scouts: [side], carrier: null, traps: [], vial: false });
  }
  return out;
}

/** Whose move it is, in words, from the public `moved` flags. */
export function turnText(
  g: Pick<FogGame, 'status' | 'awaitingReveal' | 'moved' | 'round'>,
): string {
  if (g.status === 'waiting') return 'Waiting for a second player to join.';
  if (g.status !== 'playing') return '';
  if (g.awaitingReveal)
    return `Both moves are in for round ${g.round}. It was resolved under FHE; its public outcome is being published with the KMS proof.`;
  const waiting = ([0, 1] as const).filter((side) => !g.moved[side]);
  const name = (side: FogSide) => `side ${side + 1}`;
  if (waiting.length === 0) return `Round ${g.round}: both moves are in, resolving under FHE.`;
  if (waiting.length === 2)
    return `Round ${Math.min(g.round, FOG_MAX_ROUNDS)}: both sides are choosing a sealed move.`;
  return `Round ${g.round}: ${name(waiting[0]!)} to move (${name((1 - waiting[0]!) as FogSide)} has sealed its move).`;
}

/** m:ss for the move clock. */
export const fmtClock = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/**
 * Every FogSkirm transaction, on Etherscan: the game's whole on-chain history, readable by anyone.
 * (There is no /onchain page in the app; this used to point at one and 404ed.)
 */
export function onchainActivityUrl(): string {
  const address = zamaConfig.contracts.fog;
  return address ? `${zamaConfig.explorerUrl}/address/${address}` : zamaConfig.explorerUrl;
}
