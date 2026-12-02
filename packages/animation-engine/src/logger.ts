/**
 * Engine logging path.
 *
 * The animation engine is a leaf library — it has no app-level config,
 * Sentry binding, or kiosk log-suppression of its own. Rather than scatter
 * raw `console.*` calls (CLAUDE.md Rule 8 forbids `console.log` for
 * diagnostics), every diagnostic goes through this single injectable sink.
 *
 * The default writes warnings to the host console so a misconfigured spec
 * is still visible in dev. Consumers that own a leveled logger — the player
 * (`apps/player/src/utils/logger.ts`) and the dashboard — can replace it via
 * {@link setAnimationEngineLogger} so engine warnings flow through the same
 * gated / Sentry-integrated path as the rest of the app and never leak an
 * unbounded `console.warn` backlog on a 24/7 kiosk.
 */

/**
 * Minimal log surface the engine needs. Intentionally narrow so any host
 * logger (the player's leveled console, a NestJS `Logger`, a test spy) can
 * satisfy it without adaptation.
 */
export interface AnimationEngineLogger {
  warn(message: string): void;
}

/**
 * Default sink — emits to the host console's `warn` channel when present,
 * and is a no-op in any runtime without a console (defensive; SSR / worker).
 */
const consoleLogger: AnimationEngineLogger = {
  warn(message: string): void {
    const host = (globalThis as unknown as { console?: Console }).console;
    if (host && typeof host.warn === 'function') {
      // eslint-disable-next-line no-console
      host.warn(message);
    }
  },
};

let activeLogger: AnimationEngineLogger = consoleLogger;

/**
 * Install a host-provided logger for all engine diagnostics. Pass `null`
 * to restore the built-in console default. Returns the previous logger so
 * tests can save / restore without reaching into module internals.
 */
export function setAnimationEngineLogger(
  logger: AnimationEngineLogger | null,
): AnimationEngineLogger {
  const previous = activeLogger;
  activeLogger = logger ?? consoleLogger;
  return previous;
}

/**
 * Emit an engine warning through the active logger. All call sites prefix
 * their message with `[animation-engine]` so the source is unambiguous in a
 * shared console.
 */
export function warn(message: string): void {
  activeLogger.warn('[animation-engine] ' + message);
}
