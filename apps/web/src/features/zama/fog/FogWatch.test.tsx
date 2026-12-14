// The spectator view and the verified replay against a fake, read-only FogSkirm. The spectator must
// never draw a hidden value before the reveal (and never even ask for the replay); the replay must
// mark rounds that match the chain and flag the ones that do not.
import { replayFogGame, fogTile, type FogOutcome } from '@skirm/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { FogGame, FogRevealed } from './fog';
import { FogRecent } from './FogRecent';
import { FogWatch } from './FogWatch';
import { gameLinks, recentGames, spectatorContents, turnText, type FogWatchApi } from './watch';

const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';

const header = (over: Partial<FogGame> = {}): FogGame => ({
  id: 7n,
  players: [A, B],
  status: 'playing',
  round: 3,
  roundsPlayed: 2,
  awaitingReveal: false,
  moved: [true, false],
  moveWindow: 600,
  deadline: Math.floor(Date.now() / 1000) + 125,
  winner: 0,
  endReason: 'none',
  revealed: false,
  ...over,
});

// Side 0 walks south to the vial on 12, back north and delivers in round 4 (see replay.test.ts).
const INPUT = {
  traps: [
    [15, 16],
    [5, 6],
  ] as [[number, number], [number, number]],
  vialCol: 2,
  moves: [
    [3, 0],
    [3, 0],
    [1, 0],
    [1, 0],
  ] as [number, number][],
};
const REPLAY = replayFogGame(INPUT);
const REVEALED: FogRevealed = {
  ...INPUT,
  finalTiles: [fogTile(REPLAY.final.pos[0]), fogTile(REPLAY.final.pos[1])],
};
const CHAIN: FogOutcome[] = REPLAY.rounds.map((r) => r.outcome);

function fakeApi(
  game: FogGame,
  outcomes: FogOutcome[] = [],
  over: Partial<FogWatchApi> = {},
): FogWatchApi {
  return {
    read: vi.fn(async () => game),
    outcomes: vi.fn(async (_id: bigint, n: number) => outcomes.slice(0, n)),
    replay: vi.fn(async () => REVEALED),
    nextGameId: vi.fn(async () => 1n),
    ...over,
  };
}

describe('FogWatch: spectator', () => {
  it('shows only public facts while the game is live: no traps, scouts or vial', async () => {
    const outcomes = [
      { trapHit: true, vialTaken: false, winner: 0 as const },
      { trapHit: false, vialTaken: true, winner: 0 as const },
    ];
    const api = fakeApi(header(), outcomes);
    renderWithProviders(<FogWatch gameId={7n} api={api} pollMs={50} />);

    await screen.findByTestId('fog-watch');
    expect(screen.getByTestId('fog-watch-turn')).toHaveTextContent(
      'Round 3: side 2 to move (side 1 has sealed its move).',
    );
    expect(screen.getByTestId('fog-watch-clock')).toHaveTextContent(/^2:0[45]$/);
    expect(screen.getByTestId('fog-sealed')).toHaveTextContent('🔒 Trap positions');
    await waitFor(() =>
      expect(screen.getByTestId('fog-log')).toHaveTextContent('R1 A flood switch went off'),
    );
    expect(screen.getByTestId('fog-log')).toHaveTextContent('R2 Someone lifted the seed vial');

    // Nothing hidden is drawn: every tile is sealed fog, with no markers at all.
    const board = screen.getByTestId('fog-board');
    expect(board).toHaveAttribute('data-mode', 'watch');
    expect(within(board).queryByTestId(/fog-(trap|scout|vial)/)).toBeNull();
    expect(board.textContent).not.toMatch(/[≈⚗]/);
    for (const tile of [0, 7, 12, 22, 24])
      expect(screen.getByTestId(`fog-tile-${tile}`)).toHaveAccessibleName(
        /sealed until the game ends/,
      );
    // The spectator never asks for the revealed board while it is sealed.
    await new Promise((r) => setTimeout(r, 120));
    expect(api.replay).not.toHaveBeenCalled();
  });

  it('draws only the public start positions before round 1 resolves', async () => {
    renderWithProviders(
      <FogWatch
        gameId={7n}
        api={fakeApi(header({ round: 1, roundsPlayed: 0, moved: [false, false] }))}
      />,
    );
    await screen.findByTestId('fog-watch');
    expect(screen.getByTestId('fog-tile-2')).toContainElement(screen.getByTestId('fog-scout-0'));
    expect(screen.getByTestId('fog-tile-22')).toContainElement(screen.getByTestId('fog-scout-1'));
    expect(screen.queryByTestId(/fog-(trap|vial)/)).toBeNull();
    expect(screen.getByTestId('fog-watch-turn')).toHaveTextContent('both sides are choosing');
  });

  it('keeps the board sealed for an ended game whose reveal is not published yet', async () => {
    const api = fakeApi(
      header({ status: 'ended', winner: 1, endReason: 'delivered', roundsPlayed: 4, round: 4 }),
      CHAIN,
    );
    renderWithProviders(<FogWatch gameId={7n} api={api} />);
    expect(await screen.findByTestId('fog-watch-result')).toHaveTextContent('Side 1 wins.');
    expect(screen.getByTestId('fog-watch-turn')).toHaveTextContent('Waiting for the reveal');
    expect(screen.queryByTestId(/fog-(trap|scout|vial)/)).toBeNull();
    expect(api.replay).not.toHaveBeenCalled();
  });
});

describe('FogWatch: verified replay', () => {
  const ended = header({
    status: 'ended',
    winner: 1,
    endReason: 'delivered',
    roundsPlayed: 4,
    round: 4,
    revealed: true,
  });

  it('replays every round on the board and marks each one as matching the chain', async () => {
    renderWithProviders(<FogWatch gameId={7n} api={fakeApi(ended, CHAIN)} />);
    const verdict = await screen.findByTestId('fog-replay-verdict');
    expect(verdict).toHaveTextContent('✓ Every round matches the chain');
    expect(
      within(verdict)
        .getAllByTestId('fog-replay-final')
        .map((li) => li.textContent),
    ).toEqual([
      expect.stringContaining('✓ Final tiles match the chain'),
      expect.stringContaining('✓ Ended on a delivery'),
    ]);
    expect(
      within(screen.getByTestId('fog-replay-rounds'))
        .getAllByRole('listitem')
        .map((li) => li.textContent?.slice(0, 4)),
    ).toEqual(['✓ R1', '✓ R2', '✓ R3', '✓ R4']);

    // The last frame: side 0 home carrying the vial, the traps now visible.
    expect(screen.getByTestId('fog-tile-2')).toHaveAccessibleName(/side 1 scout carrying the vial/);
    expect(screen.getByTestId('fog-tile-5')).toHaveAccessibleName(/side 2 flood switch/);
    expect(screen.getByTestId('fog-tile-15')).toHaveAccessibleName(/side 1 flood switch/);

    // Scrub back to the start: scouts at home, the vial on its tile.
    await userEvent.click(screen.getByRole('button', { name: /R2/ }));
    expect(screen.getByTestId('fog-replay-match')).toHaveTextContent('✓ matches the chain');
    expect(screen.getByTestId('fog-replay-round')).toHaveTextContent(
      'Moves: side 1 south, side 2 stay',
    );
    for (let i = 0; i < 2; i++) await userEvent.click(screen.getByTestId('fog-replay-prev'));
    expect(screen.getByTestId('fog-replay-prev')).toBeDisabled();
    expect(screen.getByTestId('fog-tile-12')).toContainElement(screen.getByTestId('fog-vial'));
    expect(screen.getByTestId('fog-tile-2')).toContainElement(screen.getByTestId('fog-scout-0'));
  });

  it('flags a round where the chain disagrees with the replay', async () => {
    const forged = CHAIN.map((o, i) => (i === 2 ? { ...o, trapHit: true } : o));
    renderWithProviders(<FogWatch gameId={7n} api={fakeApi(ended, forged)} />);
    const verdict = await screen.findByTestId('fog-replay-verdict');
    expect(verdict).toHaveTextContent('✗ 1 round disagrees with the replay');
    const rounds = within(screen.getByTestId('fog-replay-rounds')).getAllByRole('listitem');
    expect(rounds.map((li) => li.textContent?.slice(0, 4))).toEqual([
      '✓ R1',
      '✓ R2',
      '✗ R3',
      '✓ R4',
    ]);
    await userEvent.click(screen.getByRole('button', { name: /R3/ }));
    expect(screen.getByTestId('fog-replay-match')).toHaveTextContent(
      '✗ mismatch: trap hit: replay no, chain yes',
    );
  });

  it('flags final tiles that differ from the replay', async () => {
    const api = fakeApi(ended, CHAIN, {
      replay: vi.fn(async () => ({ ...REVEALED, finalTiles: [7, 22] as [number, number] })),
    });
    renderWithProviders(<FogWatch gameId={7n} api={api} />);
    const verdict = await screen.findByTestId('fog-replay-verdict');
    expect(verdict).toHaveTextContent('✗ The record disagrees with the replay');
    expect(verdict).toHaveTextContent('✗ Final tiles differ from the chain');
  });
});

describe('Fog lobby list', () => {
  it('lists recent games newest first with Watch and Replay links', async () => {
    const games: Record<string, FogGame> = {
      '3': header({ id: 3n, status: 'playing' }),
      '2': header({ id: 2n, status: 'ended', winner: 2, endReason: 'timeout', revealed: true }),
      '1': header({ id: 1n, status: 'cancelled' }),
    };
    const api = {
      nextGameId: vi.fn(async () => 4n),
      read: vi.fn(async (id: bigint) => games[String(id)]!),
    };
    renderWithProviders(<FogRecent api={api} />);
    expect(await screen.findByTestId('fog-watch-3')).toHaveAttribute('href', '/fog/3');
    expect(screen.getByTestId('fog-replay-2')).toHaveAttribute('href', '/fog/2');
    expect(screen.queryByTestId('fog-replay-3')).toBeNull();
    expect(screen.getByTestId('fog-recent-2')).toHaveTextContent('side 2 won · revealed');
    expect(screen.getByTestId('fog-recent-1')).toHaveTextContent('called off');
    expect(screen.getByRole('link', { name: 'See all on-chain activity' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^https:\/\/sepolia\.etherscan\.io/),
    );
  });
});

describe('watch helpers', () => {
  it('reads the latest games, skipping unknown ids', async () => {
    const read = vi.fn(async (id: bigint) =>
      header({ id, status: id === 9n ? 'none' : 'playing' }),
    );
    const got = await recentGames({ nextGameId: async () => 10n, read }, 3);
    expect(read.mock.calls.map((c) => c[0])).toEqual([9n, 8n, 7n]);
    expect(got.map((g) => g.id)).toEqual([8n, 7n]);
    expect(await recentGames({ nextGameId: async () => 1n, read: vi.fn() })).toEqual([]);
  });

  it('links live games to Watch and revealed ones to Replay', () => {
    expect(gameLinks({ status: 'playing', revealed: false })).toEqual({
      watch: true,
      replay: false,
    });
    expect(gameLinks({ status: 'ended', revealed: false })).toEqual({ watch: true, replay: false });
    expect(gameLinks({ status: 'ended', revealed: true })).toEqual({ watch: false, replay: true });
    expect(gameLinks({ status: 'cancelled', revealed: false })).toEqual({
      watch: false,
      replay: false,
    });
  });

  it('says whose turn it is from the public flags', () => {
    expect(turnText(header({ moved: [false, true] }))).toBe(
      'Round 3: side 1 to move (side 2 has sealed its move).',
    );
    expect(turnText(header({ awaitingReveal: true }))).toMatch(/resolved under FHE/);
    expect(turnText(header({ status: 'waiting' }))).toMatch(/second player/);
  });

  it('only exposes the start positions, and only before round 1 resolves', () => {
    expect([...spectatorContents({ status: 'playing', roundsPlayed: 0 }).keys()].sort()).toEqual([
      2, 22,
    ]);
    expect(spectatorContents({ status: 'playing', roundsPlayed: 1 }).size).toBe(0);
    expect(spectatorContents({ status: 'ended', roundsPlayed: 0 }).size).toBe(0);
  });
});
