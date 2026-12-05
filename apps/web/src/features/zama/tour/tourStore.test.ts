import { afterEach, describe, expect, it } from 'vitest';
import {
  createTourStore,
  findTourTarget,
  onRoute,
  TOUR_STORAGE_KEY,
  tourStartFrom,
} from './tourStore';

/** An in-memory Storage, so a "page load" is a new store over the same storage. */
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

describe('judge mode step engine', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('starts inactive, then steps next and back within the steps', () => {
    const t = createTourStore(3, () => null);
    expect(t.get()).toEqual({ active: false, index: 0 });
    t.back();
    t.next();
    expect(t.get().active).toBe(false); // nothing moves while no tour runs
    t.start();
    expect(t.get()).toEqual({ active: true, index: 0 });
    t.back();
    expect(t.get().index).toBe(0); // no step before the first
    t.next();
    t.next();
    expect(t.get()).toEqual({ active: true, index: 2 });
    t.back();
    expect(t.get().index).toBe(1);
  });

  it('finishes on Next from the last step, and on exit', () => {
    const t = createTourStore(2, () => null);
    t.start(1);
    t.next();
    expect(t.get().active).toBe(false);
    t.start();
    t.exit();
    expect(t.get()).toEqual({ active: false, index: 0 });
  });

  it('clamps a start step into range', () => {
    const t = createTourStore(3, () => null);
    t.start(9);
    expect(t.get().index).toBe(2);
    t.start(-4);
    expect(t.get().index).toBe(0);
  });

  it('notifies subscribers on each change and stops after unsubscribe', () => {
    const t = createTourStore(3, () => null);
    let calls = 0;
    const off = t.subscribe(() => calls++);
    t.start();
    t.next();
    off();
    t.exit();
    expect(calls).toBe(2);
  });

  it('survives a page load through session storage, and forgets the tour on exit', () => {
    const storage = memoryStorage();
    const first = createTourStore(5, () => storage);
    first.start();
    first.next();
    first.next();
    expect(JSON.parse(storage.getItem(TOUR_STORAGE_KEY)!)).toEqual({ index: 2 });
    const reloaded = createTourStore(5, () => storage);
    expect(reloaded.get()).toEqual({ active: true, index: 2 });
    reloaded.exit();
    expect(storage.getItem(TOUR_STORAGE_KEY)).toBeNull();
    expect(createTourStore(5, () => storage).get().active).toBe(false);
  });

  it('ignores a corrupt or out-of-range stored step', () => {
    const storage = memoryStorage();
    storage.setItem(TOUR_STORAGE_KEY, '{not json');
    expect(createTourStore(3, () => storage).get().active).toBe(false);
    storage.setItem(TOUR_STORAGE_KEY, JSON.stringify({ index: 42 }));
    expect(createTourStore(3, () => storage).get()).toEqual({ active: true, index: 2 });
  });

  it('works when storage throws (private windows, blocked storage)', () => {
    const broken = () => {
      throw new Error('blocked');
    };
    const t = createTourStore(3, broken);
    expect(t.get().active).toBe(false);
    t.start();
    t.next();
    expect(t.get()).toEqual({ active: true, index: 1 });
  });

  it('reads ?tour=zama (and an optional 1-based &step) from a URL', () => {
    expect(tourStartFrom('')).toBeNull();
    expect(tourStartFrom('tour=other')).toBeNull();
    expect(tourStartFrom('tour=zama')).toBe(0);
    expect(tourStartFrom('?id=x&tour=zama&step=3')).toBe(2);
    expect(tourStartFrom('tour=zama&step=0')).toBe(0);
    expect(tourStartFrom('tour=zama&step=abc')).toBe(0);
  });

  it("matches a step's route by path and the query values it sets", () => {
    expect(
      onRoute('/verify?id=fixture-sealed-round', '/verify', 'id=fixture-sealed-round&tour=zama'),
    ).toBe(true);
    expect(onRoute('/verify?id=fixture-sealed-round', '/verify', '')).toBe(false);
    expect(onRoute('/verify?id=fixture-sealed-round', '/verify', 'id=other')).toBe(false);
    expect(onRoute('/market', '/market', 'q=x')).toBe(true);
    expect(onRoute('/market', '/fog', '')).toBe(false);
  });

  it('finds the first element with the data-tour value, or nothing', () => {
    document.body.innerHTML = '<p data-tour="a" id="one"></p><p data-tour="a" id="two"></p>';
    expect(findTourTarget('a')?.id).toBe('one');
    expect(findTourTarget('b')).toBeNull();
  });
});
