/**
 * Sentry — Node.js server runtime init.
 *
 * Runs on every Next.js route handler + server component call on the
 * Node runtime. DSN is read from SENTRY_DSN (NOT prefixed with
 * NEXT_PUBLIC) because we don't want to leak the server DSN into the
 * client bundle.
 *
 * Uses defensive dynamic require so tsc doesn't need @sentry/nextjs
 * on disk to compile this file.
 */

(function initSentryServer(): void {
  const dsn = process.env.SENTRY_DSN;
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
        integrations?: unknown[];
        beforeSend?: (event: unknown) => unknown;
      }): void;
    };

    const sampleRateRaw = process.env.SENTRY_SAMPLE_RATE ?? '0.1';
    const parsed = Number.parseFloat(sampleRateRaw);
    const tracesSampleRate = Number.isFinite(parsed) ? parsed : 0.1;

    Sentry.init({
      dsn,
      environment:
        process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'production',
      tracesSampleRate,
      integrations: [],
      beforeSend(event: unknown) {
        if (event && typeof event === 'object' && 'request' in event) {
          const req = (event as { request?: { headers?: Record<string, string>; cookies?: unknown } }).request;
          if (req?.headers) {
            for (const key of Object.keys(req.headers)) {
              if (/^(authorization|cookie|x-api-key|x-org-id)$/i.test(key)) {
                req.headers[key] = '[redacted]';
              }
            }
          }
          if (req && 'cookies' in req) {
            req.cookies = undefined;
          }
        }
        return event;
      },
    });
  } catch {
    // @sentry/nextjs not installed — silently skip.
  }
})();
