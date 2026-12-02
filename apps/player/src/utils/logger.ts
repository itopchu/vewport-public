import { env } from './env';

/**
 * Leveled console for the player.
 *
 * A signage screen runs the same document for days or weeks without a
 * reload. Every `console.*` call retains its arguments in the browser's
 * console buffer for the page's lifetime, so a steady-state informational
 * line — the 30s heartbeat ack, socket lifecycle, every `content:updated`
 * — is an unbounded memory growth on a 24/7 kiosk (the heartbeat ack
 * alone is ~2,880 retained entries/day).
 *
 * `debug`/`info` are therefore suppressed in production builds. They stay
 * on in dev and can be forced on for a remote field diagnosis without a
 * rebuild via `VITE_PLAYER_DEBUG=1` (see `env.debugLogging`). The gate is
 * read per-call (not cached at module load) so the override and tests can
 * flip it; the cost is one boolean property read on an already-cheap path.
 *
 * `warn`/`error` always emit: they are low-frequency, actionable, and
 * picked up by Sentry's console integration — silencing them would blind
 * remote support.
 *
 * Call sites keep their own `[sc-player]` prefix; this is a thin gate,
 * not a formatter.
 */

type ConsoleArgs = readonly unknown[];

export const logger = {
  debug(...args: ConsoleArgs): void {
    if (env.debugLogging) {
      // eslint-disable-next-line no-console
      console.debug(...args);
    }
  },
  info(...args: ConsoleArgs): void {
    if (env.debugLogging) {
      // eslint-disable-next-line no-console
      console.info(...args);
    }
  },
  warn(...args: ConsoleArgs): void {
    // eslint-disable-next-line no-console
    console.warn(...args);
  },
  error(...args: ConsoleArgs): void {
    // eslint-disable-next-line no-console
    console.error(...args);
  },
} as const;
