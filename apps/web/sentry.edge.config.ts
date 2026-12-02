/**
 * Sentry — Edge runtime init.
 *
 * Required by @sentry/nextjs for edge middleware + edge route handlers.
 * Vewport doesn't currently ship edge routes but the file must
 * exist for `withSentryConfig` to resolve cleanly. No-op unless a DSN
 * is provided.
 */

(function initSentryEdge(): void {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn || dsn.length === 0) return;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-require-imports, no-eval
  const requireFn: ((spec: string) => any) | undefined = eval('typeof require === "function" ? require : undefined');
  if (typeof requireFn !== 'function') return;

  try {
    const Sentry = requireFn('@sentry/nextjs') as {
      init(options: { dsn: string; environment: string; tracesSampleRate: number }): void;
    };

    const sampleRateRaw = process.env.SENTRY_SAMPLE_RATE ?? '0.1';
    const parsed = Number.parseFloat(sampleRateRaw);
    const tracesSampleRate = Number.isFinite(parsed) ? parsed : 0.1;

    Sentry.init({
      dsn,
      environment:
        process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'production',
      tracesSampleRate,
    });
  } catch {
    // @sentry/nextjs not installed — silently skip.
  }
})();
