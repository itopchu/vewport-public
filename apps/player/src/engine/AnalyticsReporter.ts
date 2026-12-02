import type { PlayEventEndedReason } from '@vewport/shared-types';
import { SCREEN_SLUG_HEADER } from '@vewport/shared-types';
import { getEffectiveScreenSlug } from '../utils/storage';
import { logger } from '../utils/logger';

/**
 * Shape accepted by `POST /v1/analytics/events`. Must mirror
 * `PlayEventInputDto` on the API — keep both in sync.
 */
export interface AnalyticsEventInput {
  screenId: string;
  designId: string | null;
  playlistId: string | null;
  playlistItemId: string | null;
  startedAt: string;
  durationSeconds: number;
  endedReason: PlayEventEndedReason;
}

export interface AnalyticsReporterOptions {
  /** e.g. `https://api.vewport.com/v1` — no trailing slash. */
  apiBaseUrl: string;
  /** Opaque screen token — sent verbatim as a Bearer credential. */
  screenToken: string;
  /** Override for tests — defaults to production values. */
  flushIntervalMs?: number;
  maxBufferSize?: number;
  maxRetries?: number;
  /** Swappable clock for tests. */
  now?: () => number;
  /** Swappable fetch for tests. */
  fetchImpl?: typeof fetch;
  /**
   * Invoked ONCE when the API definitively rejects this screen's token with a
   * 401 (rotated/revoked/deleted screen, slug mismatch). Mirrors the
   * SocketManager `onAuthRejected` circuit-breaker: the reporter stops POSTing
   * and the engine unpairs to the pairing screen rather than retry-storming a
   * dead token forever. A plain network failure or any other status does NOT
   * trigger it — those still back off and retry.
   */
  onAuthRejected?: (reason: string) => void;
}

const DEFAULT_FLUSH_INTERVAL_MS = 60 * 1000;
const DEFAULT_MAX_BUFFER = 100;
const DEFAULT_MAX_RETRIES = 5;
const RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

/**
 * Batches play-events produced by the ContentRenderer and ships them to the
 * API in chunks. Design constraints:
 *
 *   - Events never sit on the client longer than `flushIntervalMs` (60s).
 *   - The buffer auto-flushes at `maxBufferSize` (100) to bound memory.
 *   - `beforeunload` and `pagehide` force a synchronous `keepalive` fetch so a
 *     signoff or browser close doesn't lose the last minute of data. (Not
 *     `sendBeacon`: it can't carry the auth headers this endpoint requires.)
 *   - Network failures back off exponentially (1s → 30s), capped at
 *     `maxRetries` retries per batch. After that the batch is dropped with a
 *     warning — we never pile infinite retries onto a permanently broken
 *     endpoint.
 *
 * The reporter is independent of React: `PlayerView` owns the lifecycle and
 * calls `start()` / `stop()` explicitly.
 */
export class AnalyticsReporter {
  private readonly apiBaseUrl: string;
  private readonly screenToken: string;
  private readonly flushIntervalMs: number;
  private readonly maxBufferSize: number;
  private readonly maxRetries: number;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private readonly onAuthRejected: ((reason: string) => void) | null;

  private buffer: AnalyticsEventInput[] = [];
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private flushing = false;
  /**
   * Latches true on the first definitive 401 so the auth-rejection callback
   * fires exactly once and no further batches are POSTed against a dead token.
   */
  private authRejected = false;
  private unloadHandler: (() => void) | null = null;
  private pagehideHandler: (() => void) | null = null;

  constructor(options: AnalyticsReporterOptions) {
    this.apiBaseUrl = options.apiBaseUrl.replace(/\/+$/, '');
    this.screenToken = options.screenToken;
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.maxBufferSize = options.maxBufferSize ?? DEFAULT_MAX_BUFFER;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.now = options.now ?? (() => Date.now());
    this.fetchImpl =
      options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.onAuthRejected = options.onAuthRejected ?? null;
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    this.intervalId = setInterval(() => {
      void this.flush().catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('[sc-player] analytics periodic flush failed: ' + err.message);
      });
    }, this.flushIntervalMs);

    if (typeof window !== 'undefined') {
      this.unloadHandler = (): void => this.flushBeacon();
      this.pagehideHandler = (): void => this.flushBeacon();
      window.addEventListener('beforeunload', this.unloadHandler);
      window.addEventListener('pagehide', this.pagehideHandler);
    }
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;

    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (typeof window !== 'undefined') {
      if (this.unloadHandler) {
        window.removeEventListener('beforeunload', this.unloadHandler);
        this.unloadHandler = null;
      }
      if (this.pagehideHandler) {
        window.removeEventListener('pagehide', this.pagehideHandler);
        this.pagehideHandler = null;
      }
    }

    // Final synchronous beacon — best-effort, runs on process exit too.
    this.flushBeacon();
  }

  /**
   * Called by the ContentRenderer whenever content transitions. `prev` is
   * the snapshot that just ended; the reporter writes one event per ended
   * content — `next` is passed through for logging / future use.
   */
  onContentChanged(
    prev: {
      screenId: string;
      designId: string | null;
      playlistId: string | null;
      playlistItemId: string | null;
      startedAtMs: number;
    } | null,
    next: {
      kind: 'design' | 'playlist' | 'livestream' | 'videowall' | 'sleep';
    } | null,
    reason: PlayEventEndedReason,
  ): void {
    void next;
    if (!prev) return;

    const nowMs = this.now();
    const durationSeconds = Math.max(
      0,
      Math.round((nowMs - prev.startedAtMs) / 1000),
    );

    this.buffer.push({
      screenId: prev.screenId,
      designId: prev.designId,
      playlistId: prev.playlistId,
      playlistItemId: prev.playlistItemId,
      startedAt: new Date(prev.startedAtMs).toISOString(),
      durationSeconds,
      endedReason: reason,
    });

    if (this.buffer.length >= this.maxBufferSize) {
      void this.flush().catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('[sc-player] analytics overflow flush failed: ' + err.message);
      });
    }
  }

  /**
   * Async flush with exponential backoff. Safe to call when the buffer is
   * empty (no-op) or when another flush is already in flight (merged).
   */
  async flush(): Promise<void> {
    if (this.flushing) return;
    if (this.buffer.length === 0) return;
    // Never POST without a valid token: an empty/whitespace token produces a
    // 401 "Missing screen token" loop on the server. Once auth has been
    // definitively rejected the buffer is dead — drop it rather than spin.
    if (!this.hasUsableToken()) {
      logger.debug(
        '[sc-player] analytics flush skipped — no usable screen token; dropping ' +
          String(this.buffer.length) +
          ' buffered events',
      );
      this.buffer.length = 0;
      return;
    }
    this.flushing = true;

    const batch = this.buffer.splice(0, this.buffer.length);
    try {
      await this.deliverWithRetry(batch);
    } finally {
      this.flushing = false;
    }
  }

  private async deliverWithRetry(batch: AnalyticsEventInput[]): Promise<void> {
    let attempt = 0;
    while (attempt <= this.maxRetries) {
      try {
        const response = await this.fetchImpl(this.endpoint(), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...this.authHeaders(),
          },
          body: JSON.stringify({ events: batch }),
          keepalive: true,
        });

        if (response.ok) return;

        // A definitive 401 means this screen token is dead (rotated, revoked,
        // deleted screen, slug mismatch). Retrying just hammers the server with
        // the loop this fix exists to stop — route into the SAME unpair /
        // circuit-breaker path the SocketManager uses and drop the batch.
        if (response.status === 401) {
          this.triggerAuthRejected('analytics POST returned 401');
          return;
        }

        // Other 4xx (not 429) → the server will never accept this payload; drop
        // it. A transient rejection during unpair must not spam, so this is
        // debug-level (Sentry-quiet) rather than warn.
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          logger.debug(
            '[sc-player] analytics batch of ' +
              String(batch.length) +
              ' dropped — server responded ' +
              String(response.status),
          );
          return;
        }
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('[sc-player] analytics POST failed (attempt ' +
          String(attempt + 1) + '): ' + err.message);
      }

      if (attempt === this.maxRetries) break;
      await sleep(backoffDelayMs(attempt));
      attempt += 1;
    }

    logger.warn(
      '[sc-player] dropping ' +
        String(batch.length) +
        ' analytics events after ' +
        String(this.maxRetries) +
        ' retries',
    );
  }

  /**
   * Latch the auth-rejection circuit-breaker exactly once and notify the
   * engine. After this, `hasUsableToken()` returns false so no further flush
   * POSTs against the dead token.
   */
  private triggerAuthRejected(reason: string): void {
    if (this.authRejected) return;
    this.authRejected = true;
    // The engine's onAuthRejected callback emits the single actionable warn
    // (mirrors the SocketManager flow); keep this line debug-level so we don't
    // double-log the same rejection.
    logger.debug('[sc-player] analytics auth rejected: ' + reason);
    if (this.onAuthRejected) {
      this.onAuthRejected(reason);
    }
  }

  /** True only when a token is present and auth hasn't been rejected yet. */
  private hasUsableToken(): boolean {
    return !this.authRejected && this.screenToken.trim().length > 0;
  }

  /**
   * Auth headers shared by the async retry path and the beacon fallback:
   * the Bearer screen token plus the `X-Screen-Slug` binding every other
   * authenticated player call sends, so the server's screen-URL binding
   * resolves the token to this exact screen instead of failing closed.
   */
  private authHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: 'Bearer ' + this.screenToken,
    };
    const screenSlug = getEffectiveScreenSlug();
    if (screenSlug) {
      headers[SCREEN_SLUG_HEADER] = screenSlug;
    }
    return headers;
  }

  /**
   * Synchronous, best-effort flush used during `beforeunload` / `pagehide`.
   * Uses a `keepalive` fetch (NOT `navigator.sendBeacon`) so the request can
   * carry the Bearer token + `X-Screen-Slug` auth headers this endpoint
   * requires while still surviving page teardown.
   */
  private flushBeacon(): void {
    if (this.buffer.length === 0) return;
    // No token (or a rejected one) → never fire a headerless request that the
    // server can only answer with a 401 "Missing screen token".
    if (!this.hasUsableToken()) {
      this.buffer.length = 0;
      return;
    }
    const batch = this.buffer.splice(0, this.buffer.length);
    const payload = JSON.stringify({ events: batch });
    const url = this.endpoint();

    // NOTE: `navigator.sendBeacon` cannot set request headers, so it can carry
    // neither the Bearer token nor the `X-Screen-Slug` binding this endpoint
    // requires — a beacon would arrive unauthenticated and 401. We therefore go
    // straight to a `keepalive` fetch (which CAN set headers and still survives
    // page teardown on every browser the kiosk targets).
    try {
      void this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.authHeaders(),
        },
        body: payload,
        keepalive: true,
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] analytics beacon fallback failed: ' + err.message);
    }
  }

  private endpoint(): string {
    return this.apiBaseUrl + '/analytics/events';
  }

  /** @internal — test hook. */
  get bufferSize(): number {
    return this.buffer.length;
  }
}

function backoffDelayMs(attempt: number): number {
  const clamped = Math.min(attempt, RETRY_DELAYS_MS.length - 1);
  return RETRY_DELAYS_MS[clamped] ?? 30_000;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
