/**
 * Shared helpers for widget modules. Each widget owns its lifecycle via a
 * `WidgetCleanup` function stashed in a WeakMap keyed on the widget root el.
 * The widget dispatcher calls the cleanup on dispose or when the widget
 * kind changes so timers and AbortControllers never leak across patches.
 */
export type WidgetCleanup = () => void;

export function setCleanup(
  map: WeakMap<HTMLElement, WidgetCleanup>,
  el: HTMLElement,
  cleanup: WidgetCleanup,
): void {
  const prev = map.get(el);
  if (prev) {
    try {
      prev();
    } catch {
      // ignore prior-cleanup failures
    }
  }
  map.set(el, cleanup);
}

export function runCleanup(
  map: WeakMap<HTMLElement, WidgetCleanup>,
  el: HTMLElement,
): void {
  const cleanup = map.get(el);
  if (cleanup) {
    try {
      cleanup();
    } catch {
      // ignore
    }
    map.delete(el);
  }
}

/**
 * Stable JSON stringify for shallow objects — used by widget modules to
 * compare the incoming config against the previously-applied one so we
 * avoid recreating DOM / restarting timers when nothing meaningful changed.
 */
export function shallowConfigKey(config: unknown): string {
  if (config == null || typeof config !== 'object') {
    return String(config ?? '');
  }
  const entries = Object.entries(config as Record<string, unknown>).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  return JSON.stringify(entries);
}

export function ensureHostLayout(el: HTMLElement): void {
  if (el.dataset.widgetHostReady) return;
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.fontFamily =
    '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  el.style.color = '#f8fafc';
  el.style.textAlign = 'center';
  el.style.overflow = 'hidden';
  el.dataset.widgetHostReady = '1';
}

export function readStoredKey(el: HTMLElement, key: string): string | null {
  return el.dataset[key] ?? null;
}

export function writeStoredKey(el: HTMLElement, key: string, value: string): void {
  el.dataset[key] = value;
}
