import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import { testRouter } from '@/test/router';
import { FIND_TIMEOUT_MS, JudgeTour } from './JudgeTour';
import { JudgeModeButton } from './JudgeModeButton';
import { TOUR_STEPS } from './steps';
import { createTourStore, TOUR_STORAGE_KEY } from './tourStore';
import { zamaTour } from './zamaTour';

vi.mock('@/lib/zama/config', () => ({ zamaConfig: { enabled: true, contracts: {} } }));

const step = (id: string) => TOUR_STEPS.findIndex((s) => s.id === id);
const at = (route: string) => {
  const u = new URL(route, 'http://x');
  testRouter.pathname = u.pathname;
  testRouter.search = u.search.slice(1);
};
const card = () => screen.getByTestId('zama-tour');

describe('judge mode tour', () => {
  beforeEach(() => {
    zamaTour.exit();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    act(() => zamaTour.exit());
    window.sessionStorage.clear();
    vi.useRealTimers();
  });

  it('renders nothing until a tour starts', () => {
    render(<JudgeTour />);
    expect(screen.queryByTestId('zama-tour')).toBeNull();
  });

  it('starts from ?tour=zama on any URL and opens the first step’s page', () => {
    at('/leaderboards?tour=zama');
    render(<JudgeTour />);
    expect(card()).toHaveAttribute('data-step', TOUR_STEPS[0]!.id);
    expect(testRouter.push).toHaveBeenCalledWith(TOUR_STEPS[0]!.route);
  });

  it('starts from the judge mode button, with focus on the card title', () => {
    render(
      <>
        <JudgeModeButton />
        <JudgeTour />
      </>,
    );
    fireEvent.click(screen.getByTestId('zama-judge-mode'));
    expect(screen.getByRole('dialog', { name: TOUR_STEPS[0]!.title })).toBeInTheDocument();
    expect(document.activeElement).toHaveTextContent(TOUR_STEPS[0]!.title);
  });

  it('starts from a "Who can see this?" panel', () => {
    render(
      <>
        <WhoCanSee topic="fog" />
        <JudgeTour />
      </>,
    );
    fireEvent.click(screen.getByTestId('zama-who-fog-tour'));
    expect(card()).toHaveAttribute('data-step', TOUR_STEPS[0]!.id);
  });

  it('spotlights the step’s element when it is on the page, without navigating', () => {
    at(TOUR_STEPS[0]!.route!);
    render(
      <>
        <div data-tour={TOUR_STEPS[0]!.target}>check</div>
        <JudgeTour />
      </>,
    );
    act(() => zamaTour.start(0));
    expect(screen.getByTestId('zama-tour-spot')).toBeInTheDocument();
    expect(screen.queryByTestId('zama-tour-missing')).toBeNull();
    expect(testRouter.push).not.toHaveBeenCalled();
  });

  it('finds an element that renders after the step starts (lazy panels)', async () => {
    at(TOUR_STEPS[0]!.route!);
    const { rerender } = render(<JudgeTour />);
    act(() => zamaTour.start(0));
    expect(screen.getByTestId('zama-tour-looking')).toBeInTheDocument();
    rerender(
      <>
        <div data-tour={TOUR_STEPS[0]!.target}>late</div>
        <JudgeTour />
      </>,
    );
    expect(await screen.findByTestId('zama-tour-spot')).toBeInTheDocument();
  });

  it('says there is nothing to show when the element never appears, and Next still works', () => {
    vi.useFakeTimers();
    const i = step('auctions');
    at(TOUR_STEPS[i]!.route!);
    render(<JudgeTour />);
    act(() => zamaTour.start(i));
    act(() => void vi.advanceTimersByTime(FIND_TIMEOUT_MS));
    expect(screen.getByTestId('zama-tour-missing')).toHaveTextContent(
      'Nothing to show here right now.',
    );
    expect(screen.queryByTestId('zama-tour-spot')).toBeNull();
    fireEvent.click(screen.getByTestId('zama-tour-next'));
    expect(card()).toHaveAttribute('data-step', TOUR_STEPS[i + 1]!.id);
  });

  it('goes next, back and exits with the buttons', () => {
    render(<JudgeTour />);
    act(() => zamaTour.start(0));
    fireEvent.click(screen.getByTestId('zama-tour-next'));
    expect(card()).toHaveAttribute('data-step', TOUR_STEPS[1]!.id);
    expect(testRouter.push).toHaveBeenLastCalledWith(TOUR_STEPS[1]!.route);
    fireEvent.click(screen.getByTestId('zama-tour-back'));
    expect(card()).toHaveAttribute('data-step', TOUR_STEPS[0]!.id);
    fireEvent.click(screen.getByTestId('zama-tour-exit'));
    expect(screen.queryByTestId('zama-tour')).toBeNull();
  });

  it('finishes after the last step', () => {
    render(<JudgeTour />);
    act(() => zamaTour.start(TOUR_STEPS.length - 1));
    fireEvent.click(screen.getByTestId('zama-tour-next'));
    expect(screen.queryByTestId('zama-tour')).toBeNull();
  });

  it('moves with the arrow keys, leaves on Esc and gives focus back', () => {
    render(
      <>
        <JudgeModeButton />
        <JudgeTour />
      </>,
    );
    const button = screen.getByTestId('zama-judge-mode');
    button.focus();
    fireEvent.click(button);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(card()).toHaveAttribute('data-step', TOUR_STEPS[1]!.id);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(card()).toHaveAttribute('data-step', TOUR_STEPS[0]!.id);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    act(() => void window.dispatchEvent(esc));
    expect(esc.defaultPrevented).toBe(true); // so the shell's Escape does not also go Back
    expect(screen.queryByTestId('zama-tour')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('leaves the arrow keys to fields', () => {
    render(
      <>
        <input data-testid="field" />
        <JudgeTour />
      </>,
    );
    act(() => zamaTour.start(0));
    fireEvent.keyDown(screen.getByTestId('field'), { key: 'ArrowRight' });
    expect(card()).toHaveAttribute('data-step', TOUR_STEPS[0]!.id);
  });

  it('keeps its step across a route change and a full page load', () => {
    at('/');
    const { rerender, unmount } = render(<JudgeTour />);
    act(() => zamaTour.start(0));
    act(() => zamaTour.next());
    act(() => zamaTour.next());
    const i = 2;
    expect(testRouter.push).toHaveBeenLastCalledWith(TOUR_STEPS[i]!.route);
    // The router lands on the step's page: same step, and no second push.
    testRouter.push.mockClear();
    at(TOUR_STEPS[i]!.route!);
    rerender(<JudgeTour />);
    expect(card()).toHaveAttribute('data-step', TOUR_STEPS[i]!.id);
    expect(testRouter.push).not.toHaveBeenCalled();
    // A judge who clicks elsewhere is not dragged back; the card stays.
    at('/leaderboards');
    rerender(<JudgeTour />);
    expect(card()).toHaveAttribute('data-step', TOUR_STEPS[i]!.id);
    expect(testRouter.push).not.toHaveBeenCalled();
    // A full page load reads the step back from sessionStorage.
    unmount();
    expect(JSON.parse(window.sessionStorage.getItem(TOUR_STORAGE_KEY)!)).toEqual({ index: i });
    expect(createTourStore(TOUR_STEPS.length).get()).toEqual({ active: true, index: i });
  });

  it('does not restart a running tour when ?tour=zama is still in the URL', () => {
    render(<JudgeTour />);
    act(() => zamaTour.start(3));
    at('/fog?tour=zama');
    render(<JudgeTour />);
    expect(zamaTour.get().index).toBe(3);
  });
});
