'use client';
// Judge mode: the guided tour of what skirm keeps encrypted on Zama and what it makes public.
// While a tour is on, this opens each step's page (once, when the step starts, so a judge who
// clicks around is not dragged back), waits for the step's `data-tour` element, spotlights it and
// shows the step's card. If the element never shows up (the feature is off, there is no data, the
// page needs a sign-in) the card says so and Next still works.
// Keys: → next, ← back, Esc leaves. Focus moves to the card's title on each step and goes back to
// where it was when the tour ends. Mounted once in the root layout (JudgeTourSlot), so it also
// runs on the landing page.
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isTypingTarget } from '@/components/shell/GlobalKeys';
import { TOUR_STEPS } from './steps';
import { TourCard, type TargetStatus } from './TourCard';
import { findTourTarget, onRoute, tourStartFrom } from './tourStore';
import { zamaTour } from './zamaTour';
import s from './tour.module.css';

/** How long a step waits for its element (lazy panels, chain reads) before saying it is not there. */
export const FIND_TIMEOUT_MS = 4_000;

/** Controls that use arrow keys themselves keep them. */
const ARROW_OWNERS =
  '[role="tablist"], [role="radiogroup"], [role="slider"], [role="listbox"], [role="menu"], [role="grid"]';

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function JudgeTour() {
  const state = useSyncExternalStore(zamaTour.subscribe, zamaTour.get, zamaTour.serverState);
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const search = useSearchParams()?.toString() ?? '';
  const step = state.active ? TOUR_STEPS[state.index] : undefined;

  // `?tour=zama` (on any page) starts the tour, unless one is already running.
  useEffect(() => {
    const start = tourStartFrom(search);
    if (start !== null && !zamaTour.get().active) zamaTour.start(start);
  }, [search]);

  // Open the step's page when the step starts.
  const where = useRef({ pathname, search });
  where.current = { pathname, search };
  useEffect(() => {
    if (!step?.route) return;
    if (!onRoute(step.route, where.current.pathname, where.current.search)) router.push(step.route);
  }, [step, router]);

  // Find the step's element on this page, waiting a little for lazy panels.
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [status, setStatus] = useState<TargetStatus>('looking');
  useEffect(() => {
    setTarget(null);
    setStatus('looking');
    if (!step) return;
    const found = () => {
      const el = findTourTarget(step.target);
      if (!el) return false;
      setTarget(el);
      setStatus('found');
      return true;
    };
    if (found()) return;
    const obs = new MutationObserver(() => {
      if (found()) stop();
    });
    const timer = setTimeout(() => {
      obs.disconnect();
      setStatus('missing');
    }, FIND_TIMEOUT_MS);
    const stop = () => {
      obs.disconnect();
      clearTimeout(timer);
    };
    obs.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-tour'],
    });
    return stop;
  }, [step, pathname, search]);

  // Bring the element into view, then follow it as the page scrolls or resizes.
  const [box, setBox] = useState<Box | null>(null);
  useEffect(() => {
    if (!target) {
      setBox(null);
      return;
    }
    const reduce =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView?.({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    let raf = 0;
    const measure = () => {
      if (!target.isConnected) {
        setBox(null);
        setTarget(null);
        setStatus('missing');
        return;
      }
      const r = target.getBoundingClientRect();
      setBox({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    ro?.observe(target);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      ro?.disconnect();
    };
  }, [target]);

  // Focus: the card's title on every step; back to where it was when the tour ends.
  const heading = useRef<HTMLHeadingElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const wasActive = useRef(false);
  useEffect(() => {
    if (state.active && !wasActive.current) {
      const a = document.activeElement;
      returnTo.current = a instanceof HTMLElement && a !== document.body ? a : null;
    }
    if (!state.active && wasActive.current) {
      const back = returnTo.current;
      returnTo.current = null;
      if (back?.isConnected) back.focus();
    }
    wasActive.current = state.active;
  }, [state.active]);
  useEffect(() => {
    if (state.active) heading.current?.focus({ preventScroll: true });
  }, [state.active, state.index]);

  const next = useCallback(() => zamaTour.next(), []);
  const back = useCallback(() => zamaTour.back(), []);
  const exit = useCallback(() => zamaTour.exit(), []);

  useEffect(() => {
    if (!state.active) return;
    const onKey = (e: KeyboardEvent) => {
      // A match's escape layer or a screen's own handler already used the key.
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e.target) || document.querySelector('[role="dialog"][aria-modal="true"]'))
        return;
      if (e.key === 'Escape') {
        // preventDefault also stops GlobalKeys going Back (it checks after the event).
        e.preventDefault();
        exit();
        return;
      }
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      if (e.target instanceof Element && e.target.closest(ARROW_OWNERS)) return;
      e.preventDefault();
      if (e.key === 'ArrowRight') next();
      else back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.active, next, back, exit]);

  if (!step) return null;
  const PAD = 6;
  return (
    <>
      {box ? (
        <div
          className={s.spot}
          aria-hidden="true"
          data-testid="zama-tour-spot"
          style={{
            top: box.top - PAD,
            left: box.left - PAD,
            width: box.width + 2 * PAD,
            height: box.height + 2 * PAD,
          }}
        />
      ) : null}
      <TourCard
        step={step}
        index={state.index}
        count={TOUR_STEPS.length}
        status={status}
        onBack={back}
        onNext={next}
        onExit={exit}
        headingRef={heading}
      />
    </>
  );
}
