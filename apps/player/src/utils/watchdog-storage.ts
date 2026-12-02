import { STORAGE_KEYS } from './constants';

/**
 * Playback-watchdog persistence (Sprint 4.5 — W1 reload budget + W2 trip
 * evidence).
 *
 * The watchdog's only remedy is `window.location.reload()`, which wipes ALL
 * in-memory state — including the watchdog's own bookkeeping. Without a
 * persisted record, a deterministically wedging asset (e.g. a corrupt video
 * pushed org-wide) reload-cycles the screen every ~5.5 minutes forever, and
 * the trip's diagnostics POST (a plain fetch racing the reload) never reaches
 * the dashboard. This module persists, in the SAME per-URL localStorage
 * bucket the player uses for token/screen/config ({@link STORAGE_KEYS}):
 *
 *  - a rolling trip BUDGET keyed by the mounted content's signature (hashed —
 *    see {@link signatureKey}) so the engine can DISARM the watchdog after
 *    repeated trips on the SAME content instead of reload-cycling; and
 *  - the last trip's evidence ({@link WatchdogTripReport}), replayed through
 *    the DiagnosticsReporter on the NEXT engine boot — strictly more reliable
 *    than racing a fetch against the reload.
 *
 * All storage access is wrapped: a full/blocked/absent localStorage degrades
 * to "no record", never a throw into the heartbeat path.
 */

/** Which stall class tripped the watchdog. */
export type WatchdogTripReason = 'no-advance' | 'mount-stall';

/**
 * Evidence of a single watchdog trip, written BEFORE the self-heal reload and
 * POSTed via the DiagnosticsReporter on the next engine boot (then cleared).
 */
export interface WatchdogTripReport {
  reason: WatchdogTripReason;
  /** Item the playhead sat on, or null for a first-mount (pre-commit) stall. */
  itemId: string | null;
  /** Ms the stalled item/mount had been on screen when the trip fired. */
  elapsedMs: number;
  /** Hashed content-signature key of the mounted program (see signatureKey). */
  signature: string;
  /** Which trip within the rolling budget window this was (1-based). */
  tripCount: number;
  /** ISO timestamp of the trip. */
  timestamp: string;
}

/**
 * The persisted watchdog state: at most ONE record exists, always for the
 * most recent tripping content. A trip on DIFFERENT content (signature key
 * mismatch) or after a clean hour replaces/clears it.
 */
export interface WatchdogTripRecord {
  /** Hashed content-signature key the trips below belong to. */
  signature: string;
  /** Trips recorded for this signature within the rolling window. */
  count: number;
  /** Epoch ms of the most recent trip. */
  lastTripAt: number;
  /** Trip evidence awaiting boot replay; null once replayed. */
  pendingReport: WatchdogTripReport | null;
}

/**
 * Short, deterministic key for a content signature. `contentSignature()`
 * returns the full normalised payload JSON (easily kilobytes); the budget
 * record only needs IDENTITY, so a 32-bit FNV-1a hex digest keeps the
 * localStorage record and diagnostics messages small. A collision merely
 * shares a reload budget between two programs — harmless for a safety valve.
 */
export function signatureKey(signature: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < signature.length; i += 1) {
    hash ^= signature.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Read the persisted trip record, or null when absent/corrupt/blocked. */
export function getWatchdogTripRecord(): WatchdogTripRecord | null {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEYS.watchdog);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isWatchdogTripRecord(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Persist the trip record. Best-effort — a blocked store is non-fatal. */
export function setWatchdogTripRecord(record: WatchdogTripRecord): void {
  try {
    window.localStorage.setItem(STORAGE_KEYS.watchdog, JSON.stringify(record));
  } catch {
    // localStorage full/blocked — the budget degrades to in-memory only.
  }
}

/** Forget the trip record (signature changed / clean hour elapsed). */
export function clearWatchdogTripRecord(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEYS.watchdog);
  } catch {
    // ignore
  }
}

function isWatchdogTripRecord(value: unknown): value is WatchdogTripRecord {
  if (value === null || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  if (typeof rec['signature'] !== 'string') return false;
  if (typeof rec['count'] !== 'number' || !Number.isFinite(rec['count'])) {
    return false;
  }
  if (
    typeof rec['lastTripAt'] !== 'number' ||
    !Number.isFinite(rec['lastTripAt'])
  ) {
    return false;
  }
  if (!('pendingReport' in rec)) return false;
  const report = rec['pendingReport'];
  if (report === null) return true;
  if (typeof report !== 'object') return false;
  const rep = report as Record<string, unknown>;
  return (
    (rep['reason'] === 'no-advance' || rep['reason'] === 'mount-stall') &&
    (rep['itemId'] === null || typeof rep['itemId'] === 'string') &&
    typeof rep['elapsedMs'] === 'number' &&
    typeof rep['signature'] === 'string' &&
    typeof rep['tripCount'] === 'number' &&
    typeof rep['timestamp'] === 'string'
  );
}
