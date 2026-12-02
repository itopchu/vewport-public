/**
 * Sentry — Vewport Player (Vite/browser).
 *
 * The player fleet runs unattended on tablets/kiosks — when a bug
 * crashes the renderer, the fastest path to triage is a Sentry event
 * plus the device's deviceId + screenId (attached as tags via the
 * `setPlayerContext` helper below).
 *
 * DSN is read from VITE_SENTRY_DSN. Absent DSN = no-op.
 *
 * The @sentry/browser package is an optional dependency — we never
 * statically import it. Instead we use a dynamic `import()` wrapped in
 * a Function constructor so tsc does not try to resolve the specifier
 * at compile time. This keeps typecheck green before the main agent
 * runs `pnpm add @sentry/browser`.
 */

import { logger } from './utils/logger';

interface PlayerSentryContext {
  screenId: string | undefined;
  deviceId: string | undefined;
  appVersion: string;
}

interface SentryBrowserSdk {
  init(options: {
    dsn: string;
    environment: string;
    release?: string;
    tracesSampleRate: number;
    integrations?: unknown[];
    beforeSend?: (event: unknown) => unknown;
  }): void;
  setTags(tags: Record<string, string>): void;
}

let sentryReady = false;
let sdkPromise: Promise<SentryBrowserSdk | null> | null = null;

function loadSdk(): Promise<SentryBrowserSdk | null> {
  if (sdkPromise) return sdkPromise;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const dynamicImport = new Function('spec', 'return import(spec)') as (
    spec: string,
  ) => Promise<unknown>;
  sdkPromise = dynamicImport('@sentry/browser')
    .then((mod) => {
      if (mod && typeof mod === 'object' && 'init' in mod) {
        return mod as SentryBrowserSdk;
      }
      if (mod && typeof mod === 'object' && 'default' in mod) {
        return (mod as { default: SentryBrowserSdk }).default;
      }
      return null;
    })
    .catch(() => null);
  return sdkPromise;
}

/**
 * Initialize @sentry/browser on first call. Subsequent calls no-op.
 * Never throws — a missing @sentry/browser package logs a warning to
 * the console and falls back to no telemetry.
 */
export function initSentry(): void {
  if (sentryReady) return;

  const dsn = import.meta.env.VITE_SENTRY_DSN;
  if (typeof dsn !== 'string' || dsn.length === 0) {
    logger.info('[sc-player] Sentry disabled (no VITE_SENTRY_DSN)');
    return;
  }

  void loadSdk().then((sdk) => {
    if (!sdk) {
      logger.warn('[sc-player] Sentry init skipped — @sentry/browser not installed');
      return;
    }
    try {
      sdk.init({
        dsn,
        environment: import.meta.env.MODE,
        release: import.meta.env.VITE_APP_VERSION,
        tracesSampleRate: 0.1,
        // Kiosks run 24/7 — session replay would blow past free-tier
        // quota in an hour. Disable entirely.
        integrations: [],
        beforeSend(event: unknown) {
          if (event && typeof event === 'object' && 'request' in event) {
            const req = (event as { request?: { headers?: Record<string, string> } }).request;
            if (req?.headers) {
              for (const key of Object.keys(req.headers)) {
                if (/^(authorization|x-screen-token|x-pair-code)$/i.test(key)) {
                  req.headers[key] = '[redacted]';
                }
              }
            }
          }
          return event;
        },
      });
      sentryReady = true;
      logger.info('[sc-player] Sentry initialized');
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] Sentry init failed:', err.message);
    }
  });
}

/**
 * Attach per-screen context so events can be filtered by screen/device
 * in the Sentry UI. Safe to call before initSentry resolves — the tag
 * set is buffered by @sentry/browser.
 */
export function setPlayerContext(ctx: PlayerSentryContext): void {
  void loadSdk().then((sdk) => {
    if (!sdk) return;
    try {
      sdk.setTags({
        screenId: ctx.screenId ?? 'unpaired',
        deviceId: ctx.deviceId ?? 'unknown',
        appVersion: ctx.appVersion,
      });
    } catch {
      // Swallow — telemetry is best-effort.
    }
  });
}
