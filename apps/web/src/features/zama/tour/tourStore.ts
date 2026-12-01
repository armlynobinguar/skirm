// Judge mode's step engine: which step of the tour is showing, if any. A tiny external store (read
// with useSyncExternalStore) so the entry buttons and the overlay share it without a provider, and
// it is kept in sessionStorage so the tour survives the route changes it makes, a full page load (the
// verify fixture's links are plain anchors) and a reload. Pure apart from that storage.

/** sessionStorage key of the tour's position. */
export const TOUR_STORAGE_KEY = 'skirm.zamaTour';

export interface TourState {
  active: boolean;
  /** 0-based step index, always within the steps while active. */
  index: number;
}

export interface TourStore {
  get(): TourState;
  /** The state on the server and during hydration: no tour. */
  serverState(): TourState;
  subscribe(listener: () => void): () => void;
  start(index?: number): void;
  next(): void;
  back(): void;
  exit(): void;
}

const INACTIVE: TourState = { active: false, index: 0 };

/** sessionStorage, or null where it is missing or throws (private windows, blocked storage, SSR). */
function sessionStore(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function createTourStore(
  stepCount: number,
  storage: () => Storage | null = sessionStore,
): TourStore {
  const listeners = new Set<() => void>();
  let state: TourState | null = null;

  const clamp = (i: number) => Math.min(Math.max(0, Math.floor(i)), stepCount - 1);

  const load = (): TourState => {
    try {
      const raw = storage()?.getItem(TOUR_STORAGE_KEY);
      if (!raw) return INACTIVE;
      const v = JSON.parse(raw) as { index?: unknown };
      return typeof v.index === 'number' && Number.isFinite(v.index)
        ? { active: true, index: clamp(v.index) }
        : INACTIVE;
    } catch {
      return INACTIVE;
    }
  };

  const set = (next: TourState) => {
    state = next;
    try {
      const s = storage();
      if (next.active) s?.setItem(TOUR_STORAGE_KEY, JSON.stringify({ index: next.index }));
      else s?.removeItem(TOUR_STORAGE_KEY);
    } catch {
      /* the tour still works for this page without storage */
    }
    for (const l of listeners) l();
  };

  const get = () => (state ??= load());

  return {
    get,
    serverState: () => INACTIVE,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: (index = 0) => set({ active: true, index: clamp(index) }),
    next() {
      const s = get();
      if (!s.active) return;
      // Next on the last step finishes the tour.
      set(s.index >= stepCount - 1 ? INACTIVE : { active: true, index: s.index + 1 });
    },
    back() {
      const s = get();
      if (s.active && s.index > 0) set({ active: true, index: s.index - 1 });
    },
    exit: () => set(INACTIVE),
  };
}

/**
 * The step a URL asks to start on: `?tour=zama` is the first, `&step=3` the third (1-based).
 * null when the URL has no tour.
 */
export function tourStartFrom(search: string): number | null {
  const q = new URLSearchParams(search);
  if (q.get('tour') !== 'zama') return null;
  const n = Number(q.get('step'));
  return Number.isInteger(n) && n >= 1 ? n - 1 : 0;
}

/** Whether the current location is a step's page: same path, and every query value the step's route sets. */
export function onRoute(route: string, pathname: string, search: string): boolean {
  const want = new URL(route, 'http://x');
  if (want.pathname !== pathname) return false;
  const have = new URLSearchParams(search);
  for (const [k, v] of want.searchParams) if (have.get(k) !== v) return false;
  return true;
}

/** The element a step spotlights: the first `[data-tour="<target>"]` on the page (targets are plain kebab-case ids). */
export function findTourTarget(target: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-tour="${target}"]`);
}
