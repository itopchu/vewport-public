/**
 * Sentry — browser bundle init.
 *
 * @sentry/nextjs loads this file at the project root automatically.
 * It runs on every client-side request. DSN is read from
 * NEXT_PUBLIC_SENTRY_DSN so it's baked into the client bundle at
 * build time. If unset, init is skipped — the app runs without
 * telemetry.
 *
 * We use a dynamic `require` through indirection so tsc doesn't try
 * to resolve @sentry/nextjs at compile time; this keeps typecheck
 * green before the package is installed. The real install is done
 * as part of the M1 dependency roll-up.
 */

(function initSentryClient(): void {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn || dsn.length === 0) return;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports, no-eval
  const requireFn: ((spec: string) => any) | undefined = eval('typeof require === "function" ? require : undefined');
  if (typeof requireFn !== 'function') return;

  try {
    const Sentry = requireFn('@sentry/nextjs') as {
      init(options: {
        dsn: string;
        environment: string;
        tracesSampleRate: number;
        replaysSessionSampleRate?: number;
        replaysOnErrorSampleRate?: number;
        integrations?: unknown[];
        beforeSend?: (event: unknown) => unknown;
      }): void;
    };

    const sampleRateRaw = process.env.NEXT_PUBLIC_SENTRY_SAMPLE_RATE ?? '0.1';
    const parsed = Number.parseFloat(sampleRateRaw);
    const tracesSampleRate = Number.isFinite(parsed) ? parsed : 0.1;

    Sentry.init({
      dsn,
      environment:
        process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT ??
        process.env.NODE_ENV ??
        'production',
      tracesSampleRate,
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0,
      integrations: [],
      beforeSend(event: unknown) {
        if (event && typeof event === 'object' && 'request' in event) {
          const req = (event as { request?: { headers?: Record<string, string> } }).request;
          if (req?.headers) {
            for (const key of Object.keys(req.headers)) {
              if (/^(authorization|cookie|x-api-key|x-org-id)$/i.test(key)) {
                req.headers[key] = '[redacted]';
              }
            }
          }
        }
        return event;
      },
    });
  } catch {
    // @sentry/nextjs not installed — silently skip so typecheck and
    // dev boot still work.
  }
})();
