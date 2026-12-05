import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SEALED_FIXTURE_ID } from '@/features/verify/sealedFixture';
import { TOUR_FIXTURE_ID, TOUR_STEPS } from './steps';
import { TourCard } from './TourCard';

// Zama on, so a "Who can see this?" panel would offer its own tour button.
vi.mock('@/lib/zama/config', () => ({ zamaConfig: { enabled: true, contracts: {} } }));

const noop = () => {};

describe('judge mode step cards', () => {
  it.each(TOUR_STEPS.map((step, i) => [step.id, step, i] as const))(
    'renders the %s card',
    (_id, step, i) => {
      render(
        <TourCard
          step={step}
          index={i}
          count={TOUR_STEPS.length}
          status="found"
          onBack={noop}
          onNext={noop}
          onExit={noop}
        />,
      );
      const card = screen.getByRole('dialog', { name: step.title });
      expect(card).toHaveAttribute('data-step', step.id);
      expect(screen.getByTestId('zama-tour-count')).toHaveTextContent(
        `step ${i + 1} of ${TOUR_STEPS.length}`,
      );
      expect(screen.getByText('Encrypted:')).toBeInTheDocument();
      expect(screen.getByTestId('zama-tour-encrypted')).toHaveTextContent(step.encrypted);
      expect(screen.getByText('Public:')).toBeInTheDocument();
      expect(screen.getByTestId('zama-tour-public')).toHaveTextContent(step.public);
      expect(screen.getByTestId('zama-tour-why')).toHaveTextContent(step.whyFhe);
      expect(screen.queryByTestId('zama-tour-missing')).toBeNull();
      expect(screen.getByTestId('zama-tour-back')).toHaveProperty('disabled', i === 0);
      expect(screen.getByTestId('zama-tour-next')).toHaveTextContent(
        i === TOUR_STEPS.length - 1 ? 'Finish' : 'Next',
      );
      expect(screen.getByTestId('zama-tour-exit')).toBeInTheDocument();
    },
  );

  it('says there is nothing to show when the element is missing, and Next still works', async () => {
    const step = TOUR_STEPS.find((s) => s.id === 'auctions')!;
    const onNext = vi.fn();
    render(
      <TourCard
        step={step}
        index={2}
        count={TOUR_STEPS.length}
        status="missing"
        onBack={noop}
        onNext={onNext}
        onExit={noop}
      />,
    );
    expect(screen.getByTestId('zama-tour-missing')).toHaveTextContent(
      /Nothing to show here right now\. No sealed auction is open/,
    );
    await userEvent.click(screen.getByTestId('zama-tour-next'));
    expect(onNext).toHaveBeenCalledOnce();
  });

  it('shows a "Who can see this?" preview, without its own tour button, when that step finds no panel', () => {
    const i = TOUR_STEPS.findIndex((s) => s.id === 'who-can-see');
    render(
      <TourCard
        step={TOUR_STEPS[i]!}
        index={i}
        count={TOUR_STEPS.length}
        status="missing"
        onBack={noop}
        onNext={noop}
        onExit={noop}
      />,
    );
    expect(
      within(screen.getByTestId('zama-tour-preview')).getByText('Who can see this?'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId(/^zama-who-.*-tour$/)).toBeNull();
  });

  it('keeps the copy inside an aria-live region', () => {
    render(
      <TourCard
        step={TOUR_STEPS[0]!}
        index={0}
        count={TOUR_STEPS.length}
        status="looking"
        onBack={noop}
        onNext={noop}
        onExit={noop}
      />,
    );
    expect(screen.getByTestId('zama-tour-looking').closest('[aria-live="polite"]')).not.toBeNull();
  });
});

describe('judge mode steps', () => {
  it('has 6 to 8 steps with unique ids and kebab-case targets', () => {
    expect(TOUR_STEPS.length).toBeGreaterThanOrEqual(6);
    expect(TOUR_STEPS.length).toBeLessThanOrEqual(8);
    expect(new Set(TOUR_STEPS.map((s) => s.id)).size).toBe(TOUR_STEPS.length);
    for (const s of TOUR_STEPS) {
      expect(s.target).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      if (s.route) expect(s.route.startsWith('/')).toBe(true);
    }
  });

  it("uses the verify page's sealed fixture id", () => {
    expect(TOUR_FIXTURE_ID).toBe(SEALED_FIXTURE_ID);
  });

  it('points every step at a data-tour attribute that exists in the app', () => {
    const src = path.join(__dirname, '../../..');
    const literal = new Set<string>();
    const prefixes: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.tsx') && !p.endsWith('.test.tsx')) {
          const text = readFileSync(p, 'utf8');
          for (const m of text.matchAll(/data-tour="([^"]+)"/g)) literal.add(m[1]!);
          for (const m of text.matchAll(/data-tour=\{`([^`$]*)\$\{/g)) prefixes.push(m[1]!);
        }
      }
    };
    walk(src);
    for (const s of TOUR_STEPS)
      expect(literal.has(s.target) || prefixes.some((p) => s.target.startsWith(p)), s.target).toBe(
        true,
      );
  });
});
