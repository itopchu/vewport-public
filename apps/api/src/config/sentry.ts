/** Optional manual-only API error reporting with a minimal egress envelope. */
import { Logger } from '@nestjs/common';

const logger = new Logger('Sentry');

export interface SentryInitOptions {
  dsn: string | undefined;
  environment: string;
  /** Retained for config compatibility; performance telemetry stays disabled. */
  tracesSampleRate: number;
  release?: string;
}

interface SentrySdk {
  init(options: {
    dsn: string;
    environment: string;
    release?: string;
    defaultIntegrations: false;
    autoSessionTracking: false;
    sendClientReports: false;
    sendDefaultPii: false;
    maxBreadcrumbs: 0;
    tracesSampleRate: 0;
    beforeSend: (event: Record<string, unknown>) => Record<string, unknown>;
    beforeSendTransaction: () => null;
    beforeBreadcrumb: () => null;
  }): void;
  captureException(exception: unknown): string;
}

let activeSdk: SentrySdk | null = null;

async function loadSentrySdk(): Promise<SentrySdk | null> {
  try {
    const dynamicImport = new Function('spec', 'return import(spec)') as (
      spec: string,
    ) => Promise<unknown>;
    const mod: unknown = await dynamicImport('@sentry/node');
    if (
      mod &&
      typeof mod === 'object' &&
      'init' in mod &&
      'captureException' in mod &&
      typeof mod.init === 'function' &&
      typeof mod.captureException === 'function'
    )
      return mod as SentrySdk;
    if (mod && typeof mod === 'object' && 'default' in mod) {
      const sdk: unknown = mod.default;
      if (
        sdk &&
        typeof sdk === 'object' &&
        'init' in sdk &&
        'captureException' in sdk &&
        typeof sdk.init === 'function' &&
        typeof sdk.captureException === 'function'
      )
        return sdk as SentrySdk;
    }
    return null;
  } catch {
    return null;
  }
}

/** Build a fresh allowlisted envelope; never forward SDK/request/error context. */
function minimalEvent(
  event: Record<string, unknown>,
  metadata: SentryInitOptions,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {
    platform: 'node',
    level: 'error',
    message: 'Vewport API request failed',
    exception: { values: [{ type: 'VewportApiFailure', value: 'API request failed' }] },
  };
  if (typeof event.event_id === 'string' && /^[a-f0-9]{32}$/.test(event.event_id))
    safe.event_id = event.event_id;
  if (
    typeof event.timestamp === 'number' &&
    Number.isFinite(event.timestamp) &&
    event.timestamp >= 0
  )
    safe.timestamp = event.timestamp;
  if (/^[A-Za-z0-9_.-]{1,80}$/.test(metadata.environment)) safe.environment = metadata.environment;
  if (metadata.release && /^[A-Za-z0-9_.-]{1,80}$/.test(metadata.release))
    safe.release = metadata.release;
  return safe;
}

/**
 * No DSN/package means no SDK import/capture on the request path. Automatic
 * HTTP/console/SQL integrations, breadcrumbs and performance transactions stay
 * disabled until a separately reviewed privacy contract exists for them.
 * The optional loader is an internal offline verification seam, not a route.
 */
export async function initSentry(
  options: SentryInitOptions,
  loadSdk: () => Promise<SentrySdk | null> = loadSentrySdk,
): Promise<boolean> {
  activeSdk = null;
  if (!options.dsn || options.dsn.trim().length === 0) {
    logger.log('Sentry disabled (no SENTRY_DSN configured)');
    return false;
  }
  try {
    const sdk = await loadSdk();
    if (!sdk) {
      logger.warn('Sentry init skipped — SDK unavailable');
      return false;
    }
    const metadata = { ...options };
    sdk.init({
      dsn: options.dsn,
      environment: options.environment,
      release: options.release,
      defaultIntegrations: false,
      autoSessionTracking: false,
      sendClientReports: false,
      sendDefaultPii: false,
      maxBreadcrumbs: 0,
      tracesSampleRate: 0,
      beforeSend: (event) => minimalEvent(event, metadata),
      beforeSendTransaction: () => null,
      beforeBreadcrumb: () => null,
    });
    activeSdk = sdk;
    logger.log('Sentry manual API diagnostics enabled; performance telemetry disabled');
    return true;
  } catch {
    logger.warn('Sentry initialization failed');
    return false;
  }
}

/** The caller's error/cause/custom fields never enter the SDK. */
export async function captureException(_error: unknown): Promise<void> {
  const sdk = activeSdk;
  if (!sdk) return;
  try {
    sdk.captureException(new Error('Vewport API request failed'));
  } catch {
    logger.warn('Sentry capture failed');
  }
}
