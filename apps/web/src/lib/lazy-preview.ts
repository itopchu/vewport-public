/**
 * Shared primitives for lazy, cheap list-card previews. Promoted out of
 * `CompositionMiniPreview` (its original private implementation) on the
 * second consumer — `PlaylistCard`'s first-item preview — per the
 * REUSABILITY ladder. Everything here is deliberately framework-free so
 * both React components and plain resolver functions can share it.
 *
 * The three pieces implement the grid-preview contract:
 *  - {@link createTtlPromiseCache}: module-level promise caches dedupe
 *    id → resolved-preview lookups across every card on a page, and
 *    self-expire so an edit propagates within one TTL window instead of
 *    being pinned stale for the whole session.
 *  - {@link withPreviewGate}: one app-wide FIFO concurrency gate caps
 *    simultaneous in-flight preview fetches, so a big grid never bursts
 *    dozens of requests at once. Shared on purpose — composition cards
 *    and playlist cards on adjacent pages draw from the same budget.
 *  - {@link observeOnceVisible}: resolution is lazy; it only fires once
 *    the card scrolls near the viewport, and the observer disconnects
 *    after the first intersection.
 */

/** How long a resolved preview promise stays fresh before re-fetching. */
export const LAZY_PREVIEW_TTL_MS = 30_000;

/** Max simultaneous in-flight preview fetches across the whole app. */
const MAX_CONCURRENT = 6;

interface TtlEntry<T> {
  at: number;
  value: Promise<T>;
}

export interface TtlPromiseCache<T> {
  /** Fresh cached promise for `key`, or `null` (expired entries are dropped). */
  get(key: string): Promise<T> | null;
  set(key: string, value: Promise<T>): void;
  /** Drop an entry (e.g. after a failed fetch, to allow a later retry). */
  delete(key: string): void;
}

/**
 * A `key → Promise<T>` cache whose entries expire after `ttlMs`. Callers
 * create one per resolved shape at module level so every card on the page
 * shares it (the same design referenced by 10 compositions is fetched once).
 */
export function createTtlPromiseCache<T>(
  ttlMs: number = LAZY_PREVIEW_TTL_MS,
): TtlPromiseCache<T> {
  const map = new Map<string, TtlEntry<T>>();
  return {
    get(key: string): Promise<T> | null {
      const entry = map.get(key);
      if (!entry) return null;
      if (Date.now() - entry.at > ttlMs) {
        map.delete(key);
        return null;
      }
      return entry.value;
    },
    set(key: string, value: Promise<T>): void {
      map.set(key, { at: Date.now(), value });
    },
    delete(key: string): void {
      map.delete(key);
    },
  };
}

let active = 0;
const queue: Array<() => void> = [];

/**
 * Run `run` through the shared FIFO concurrency gate so a big grid doesn't
 * burst the network. Callers must NOT nest gated calls inside `run` (call
 * them sequentially instead) — a nested acquisition can deadlock the gate.
 */
export function withPreviewGate<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = (): void => {
      active += 1;
      run()
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          const next = queue.shift();
          if (next) next();
        });
    };
    if (active < MAX_CONCURRENT) start();
    else queue.push(start);
  });
}

/**
 * Invoke `onVisible` exactly once, the first time `node` scrolls within
 * `rootMargin` of the viewport, then disconnect. Returns a cleanup function
 * that cancels the observation (call it from the effect cleanup); after
 * `onVisible` has fired the cleanup is a harmless no-op.
 */
export function observeOnceVisible(
  node: Element,
  onVisible: () => void,
  rootMargin = '200px',
): () => void {
  let started = false;
  const io = new IntersectionObserver(
    (entries) => {
      if (started || !entries.some((e) => e.isIntersecting)) return;
      started = true;
      io.disconnect();
      onVisible();
    },
    { rootMargin },
  );
  io.observe(node);
  return (): void => {
    io.disconnect();
  };
}
