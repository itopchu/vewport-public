import {
  ScreenDiagnosticKind,
  type ScreenDiagnosticReport,
} from '@vewport/shared-types';
import { postDiagnostic } from '../utils/api';
import {
  clearDiagnosticsSpool,
  pushDiagnosticsSpool,
  readDiagnosticsSpool,
} from '../utils/diagnostics-spool';
import { logger } from '../utils/logger';

/**
 * Failure sources the player runtime feeds into the reporter. The reporter
 * maps each to a {@link ScreenDiagnosticKind} via {@link classifyFailure}.
 *
 *   - `asset`    — a media asset failed to load/decode (renderer
 *                  `onAssetError` callback).
 *   - `network`  — a fetch / WebSocket failure (config refresh, socket
 *                  drop, asset request network error).
 *   - `renderer` — the design/canvas renderer threw or a render pass
 *                  dropped (DesignRenderer.apply rejection, React error
 *                  boundary catch).
 *   - `unknown`  — anything else.
 */
export type DiagnosticSource = 'asset' | 'network' | 'renderer' | 'unknown';

/** One failure handed to the reporter. */
export interface DiagnosticInput {
  source: DiagnosticSource;
  /** The thrown value / error, if any — used for the message + stack. */
  error?: unknown;
  /** Overrides the message derived from `error`. */
  message?: string;
  /** Optional fingerprint of the content rendering when the failure hit. */
  payloadHash?: string;
}

export interface DiagnosticsReporterOptions {
  /** Token-bound screen id — the POST target. */
  screenId: string;
  /**
   * When false the reporter is inert: {@link reportError} / {@link
   * reportRecovery} are no-ops and nothing is ever POSTed. Video-wall full fork
   * Phase 4 — a wall TILE authenticates only on the tile endpoints, so it must
   * NOT POST `/screens/:id/diagnostics` (that screen-scoped route would 401/404
   * a tile token). Defaults to true so a normal screen is unchanged.
   */
  enabled?: boolean;
  /** Swappable clock for tests. */
  now?: () => number;
  /** Swappable poster for tests — defaults to the real API call. */
  postImpl?: (
    screenId: string,
    report: ScreenDiagnosticReport,
  ) => Promise<unknown>;
  /** Dedupe window in ms — identical kind+message inside it are dropped. */
  dedupeWindowMs?: number;
}

/** Don't report the same kind+message more than once per minute. */
const DEFAULT_DEDUPE_WINDOW_MS = 60_000;

/** Hard cap on persisted message length — the API caps at 2000. */
const MAX_MESSAGE_LEN = 2000;
/** Hard cap on stack length — the API caps at 8000. */
const MAX_STACK_LEN = 8000;

/**
 * Heuristic OOM detection. Browsers don't expose a clean OOM signal, but a
 * `RangeError` mentioning allocation, or a message naming heap/memory
 * exhaustion, is a strong enough tell to classify as OOM rather than the
 * generic RENDERER bucket.
 */
function looksLikeOom(error: unknown, message: string): boolean {
  const haystack = message.toLowerCase();
  if (
    haystack.includes('out of memory') ||
    haystack.includes('out-of-memory') ||
    haystack.includes('allocation failed') ||
    haystack.includes('allocation size overflow') ||
    haystack.includes('heap limit') ||
    haystack.includes('insufficient memory')
  ) {
    return true;
  }
  return (
    error instanceof RangeError &&
    haystack.includes('array buffer allocation failed')
  );
}

/**
 * Map a {@link DiagnosticInput} to a {@link ScreenDiagnosticKind}.
 *
 *   - OOM is checked first — it can surface from any source.
 *   - `asset`    -> ASSET_DECODE
 *   - `network`  -> NETWORK
 *   - `renderer` -> RENDERER
 *   - `unknown`  -> UNKNOWN
 */
export function classifyFailure(input: DiagnosticInput): ScreenDiagnosticKind {
  const message = deriveMessage(input);
  if (looksLikeOom(input.error, message)) {
    return ScreenDiagnosticKind.OOM;
  }
  switch (input.source) {
    case 'asset':
      return ScreenDiagnosticKind.ASSET_DECODE;
    case 'network':
      return ScreenDiagnosticKind.NETWORK;
    case 'renderer':
      return ScreenDiagnosticKind.RENDERER;
    case 'unknown':
    default:
      return ScreenDiagnosticKind.UNKNOWN;
  }
}

/** Extract a human-readable message from an input. */
function deriveMessage(input: DiagnosticInput): string {
  if (input.message && input.message.length > 0) {
    return input.message;
  }
  if (input.error instanceof Error) {
    return input.error.message || input.error.name || 'Unknown error';
  }
  if (input.error !== undefined && input.error !== null) {
    return String(input.error);
  }
  return 'Unknown error';
}

/** Extract a stack trace from an error, if present. */
function deriveStack(error: unknown): string | undefined {
  if (error instanceof Error && typeof error.stack === 'string') {
    return error.stack;
  }
  return undefined;
}

function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/**
 * Centralizes player crash diagnostics. The runtime feeds it failures via
 * {@link reportError}; it classifies, dedupes, and POSTs to
 * `/v1/screens/:id/diagnostics`. When a previously-failed runtime returns
 * to health the caller invokes {@link reportRecovery}, which posts a
 * `recovered: true` row exactly once per error→healthy edge.
 *
 * Hard guarantees:
 *   - A POST never throws into the render path (every call site is wrapped).
 *   - Identical kind+message failures are debounced to one per minute so a
 *     looping asset error can't flood the endpoint.
 *   - The reporter is React-independent; the PlayerEngine owns its
 *     lifecycle and calls `dispose()` on teardown.
 */
export class DiagnosticsReporter {
  private readonly screenId: string;
  private readonly enabled: boolean;
  private readonly now: () => number;
  private readonly postImpl: (
    screenId: string,
    report: ScreenDiagnosticReport,
  ) => Promise<unknown>;
  private readonly dedupeWindowMs: number;

  /** Last-seen timestamp keyed by `kind|message` for dedupe. */
  private readonly lastSeen = new Map<string, number>();
  /** True once an error has been reported and no recovery has cleared it. */
  private inErrorState = false;
  private disposed = false;

  constructor(options: DiagnosticsReporterOptions) {
    this.screenId = options.screenId;
    this.enabled = options.enabled ?? true;
    this.now = options.now ?? ((): number => Date.now());
    this.postImpl =
      options.postImpl ??
      ((screenId, report): Promise<unknown> =>
        postDiagnostic(screenId, report));
    this.dedupeWindowMs = options.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS;
  }

  /** True while the runtime is considered to be in a reported error state. */
  get hasActiveError(): boolean {
    return this.inErrorState;
  }

  /**
   * Report a runtime failure. Classifies, dedupes, and fire-and-forgets a
   * POST. Marks the reporter as "in error state" so a later
   * {@link reportRecovery} knows there is something to clear. Safe to call
   * from any code path — never throws.
   */
  reportError(input: DiagnosticInput): void {
    if (this.disposed) return;
    if (!this.enabled) return;
    try {
      const kind = classifyFailure(input);
      const message = truncate(deriveMessage(input), MAX_MESSAGE_LEN);
      const dedupeKey = kind + '|' + message;
      const nowMs = this.now();

      const last = this.lastSeen.get(dedupeKey);
      if (last !== undefined && nowMs - last < this.dedupeWindowMs) {
        // Same failure inside the dedupe window — count it as an error
        // state but don't spam the endpoint.
        this.inErrorState = true;
        return;
      }
      this.lastSeen.set(dedupeKey, nowMs);
      this.inErrorState = true;

      const stack = deriveStack(input.error);
      const report: ScreenDiagnosticReport = {
        kind,
        message,
        ts: new Date(nowMs).toISOString(),
        userAgent:
          typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
        recovered: false,
      };
      if (stack) {
        report.stack = truncate(stack, MAX_STACK_LEN);
      }
      if (input.payloadHash) {
        report.payloadHash = input.payloadHash;
      }

      this.send(report);
    } catch (error: unknown) {
      // Classification/serialization must never break the render path.
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] diagnostics reportError failed: ' + err.message);
    }
  }

  /**
   * Report a recovery back to a healthy state. No-op unless an error was
   * previously reported — this keeps the trail to one recovery row per
   * error→healthy edge instead of one per healthy heartbeat.
   */
  reportRecovery(message: string = 'Player recovered'): void {
    if (this.disposed) return;
    if (!this.enabled) return;
    if (!this.inErrorState) return;
    try {
      this.inErrorState = false;
      this.lastSeen.clear();

      const report: ScreenDiagnosticReport = {
        kind: ScreenDiagnosticKind.UNKNOWN,
        message: truncate(message, MAX_MESSAGE_LEN),
        ts: new Date(this.now()).toISOString(),
        userAgent:
          typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
        recovered: true,
      };
      this.send(report);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn(
        '[sc-player] diagnostics reportRecovery failed: ' + err.message,
      );
    }
  }

  /**
   * Mode 29 — re-send everything that failed to POST while the link was down.
   * Called by the PlayerEngine the moment the realtime channel reports it is
   * back (connect / reconnect), which is the first evidence the network is
   * usable again.
   *
   * Takes OWNERSHIP of the spool up front (read + clear) so a flush can never
   * double-post; a report whose retry also fails is re-spooled by {@link send}
   * and waits for the next reconnection. Never throws.
   */
  flushSpool(): void {
    if (this.disposed) return;
    if (!this.enabled) return;
    let pending: ScreenDiagnosticReport[] = [];
    try {
      pending = readDiagnosticsSpool();
      if (pending.length === 0) return;
      clearDiagnosticsSpool();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] diagnostics spool read failed: ' + err.message);
      return;
    }
    logger.info(
      '[sc-player] flushing ' +
        String(pending.length) +
        ' spooled diagnostic(s) after reconnect',
    );
    for (const report of pending) {
      this.send(report);
    }
  }

  /** Stop accepting reports. Called by the engine on teardown. */
  dispose(): void {
    this.disposed = true;
    this.lastSeen.clear();
  }

  /**
   * Fire-and-forget the POST. A rejected promise is logged at warn level and
   * the report is SPOOLED to localStorage (mode 29) so it can be re-sent on
   * the next reconnection — failures cluster during an outage, which is
   * exactly when the POST cannot land, so dropping them lost the most
   * valuable evidence the fleet produces. A broken diagnostics endpoint still
   * never degrades playback: everything here is off the render path and every
   * storage access is itself wrapped.
   */
  private send(report: ScreenDiagnosticReport): void {
    void Promise.resolve()
      .then(() => this.postImpl(this.screenId, report))
      .then(() => {
        logger.info(
          '[sc-player] diagnostic reported kind=' +
            report.kind +
            ' recovered=' +
            String(report.recovered ?? false),
        );
      })
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn(
          '[sc-player] diagnostic POST failed (spooled for retry): ' +
            err.message,
        );
        try {
          pushDiagnosticsSpool(report);
        } catch (spoolError: unknown) {
          const serr =
            spoolError instanceof Error
              ? spoolError
              : new Error(String(spoolError));
          logger.warn(
            '[sc-player] diagnostics spool write failed: ' + serr.message,
          );
        }
      });
  }
}
