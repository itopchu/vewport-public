/**
 * The player's ONE "nothing is playing here right now" visual.
 *
 * A screen in a shop window is watched by the business's customers, so every
 * non-playing state has to read as *intentionally on* rather than broken: a
 * live clock, today's date, the screen's own name, and one short, plain-English
 * line. Technical strings (fetch errors, stack traces, HTTP codes) never appear
 * here — they go to the logger / diagnostics endpoint instead.
 *
 * Extracted from `ContentRenderer.renderPlaceholder` so the same treatment is
 * reused by every caller that needs it (Rule 14 — reuse before build):
 *   - `ContentRenderer.renderPlaceholder` — no content assigned;
 *   - `ContentRenderer.setContentGap`      — a playlist slot whose asset died;
 *   - `components/PlaceholderCard.tsx`     — the React boot screen, before any
 *                                            config exists to build an engine.
 *
 * Chrome layer: every length is rem/em/% so the card scales with the kiosk root
 * font-size on a large wall, and every colour is a `--player-chrome-*` token
 * (no raw literals — the `no-raw-hex` gate scans this file).
 */

/** Default sub-line: the screen is healthy, it just has nothing assigned. */
export const PLACEHOLDER_WAITING = 'Waiting for content…';
/**
 * Sub-line for a KNOWN failure the player has stopped trying to paint over: a
 * dead playlist asset, or a program the watchdog disarmed on. Deliberately
 * non-technical — it tells a passer-by the screen is working and tells staff
 * that the content, not the screen, needs attention.
 */
export const PLACEHOLDER_UNAVAILABLE = 'Content unavailable';

export interface PlaceholderCardOptions {
  /**
   * This screen's name. The one thing an installer standing across the room
   * has to be able to read, so it is sized as a genuine secondary heading
   * rather than a caption.
   */
  screenName: string;
  /** Short plain-English state line. Defaults to {@link PLACEHOLDER_WAITING}. */
  subline?: string;
  /**
   * Optional second line for a reassurance such as "Retrying automatically."
   * Omitted ⇒ not rendered at all (no empty node, no reserved space).
   */
  detail?: string;
}

/** A mounted placeholder card plus the teardown for its 1s clock interval. */
export interface PlaceholderCardHandle {
  /** The card element. The caller owns where it is appended. */
  readonly el: HTMLDivElement;
  /** Stop the clock interval. Idempotent; does NOT detach the element. */
  dispose(): void;
}

/**
 * Build a placeholder card. The returned element is NOT attached — the caller
 * appends it wherever it belongs.
 *
 * The 1s clock interval self-cancels the moment the card is detached from the
 * document (callers routinely wipe their mount's `innerHTML` without routing
 * through a teardown), and `dispose()` cancels it explicitly.
 */
export function buildPlaceholderCard(
  options: PlaceholderCardOptions,
): PlaceholderCardHandle {
  const card = document.createElement('div');
  card.dataset['scRole'] = 'placeholder-card';
  card.style.textAlign = 'center';
  card.style.maxWidth = '40rem';
  card.style.padding = '2rem';

  const timeFmt = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  const dateFmt = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  const clock = document.createElement('div');
  clock.style.fontSize = '4.5rem';
  clock.style.fontWeight = '700';
  clock.style.lineHeight = '1';
  clock.style.letterSpacing = '-0.02em';
  clock.style.fontVariantNumeric = 'tabular-nums';

  const date = document.createElement('div');
  date.style.fontSize = '1rem';
  date.style.color = 'var(--player-chrome-fg-muted)';
  date.style.marginTop = '0.625rem';

  // The screen NAME is the installer's anchor — it is what they match against
  // the row they just created in the dashboard, from wherever they are
  // standing. It used to render at 0.9375rem (caption size, unreadable across
  // a room); it is now a real secondary heading under the clock.
  const name = document.createElement('div');
  name.dataset['scRole'] = 'placeholder-screen-name';
  name.textContent = options.screenName;
  name.style.fontSize = '2rem';
  name.style.fontWeight = '600';
  name.style.lineHeight = '1.2';
  name.style.letterSpacing = '-0.01em';
  name.style.color = 'var(--player-chrome-fg-strong)';
  name.style.marginTop = '1.75rem';

  const sub = document.createElement('div');
  sub.dataset['scRole'] = 'placeholder-subline';
  sub.textContent = options.subline ?? PLACEHOLDER_WAITING;
  sub.style.fontSize = '1.125rem';
  sub.style.color = 'var(--player-chrome-fg-subtle)';
  sub.style.marginTop = '0.5rem';

  const paint = (): void => {
    const now = new Date();
    clock.textContent = timeFmt.format(now);
    date.textContent = dateFmt.format(now);
  };
  paint();

  card.appendChild(clock);
  card.appendChild(date);
  card.appendChild(name);
  card.appendChild(sub);

  if (options.detail !== undefined && options.detail.length > 0) {
    const detail = document.createElement('div');
    detail.dataset['scRole'] = 'placeholder-detail';
    detail.textContent = options.detail;
    detail.style.fontSize = '1rem';
    detail.style.color = 'var(--player-chrome-fg-faint)';
    detail.style.marginTop = '0.375rem';
    card.appendChild(detail);
  }

  let timer: number | null = null;
  const stop = (): void => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };
  // Tick once a second. The `isConnected` check is what guarantees no leak
  // when a caller replaces the card's host DOM without calling dispose().
  timer = window.setInterval(() => {
    if (!clock.isConnected) {
      stop();
      return;
    }
    paint();
  }, 1000);

  return {
    el: card,
    dispose: stop,
  };
}
