import { ScreenDiagnosticKind, type ScreenDiagnosticReport } from '@vewport/shared-types';
import { STORAGE_KEYS } from './constants';

/**
 * Offline diagnostics spool (mode 29).
 *
 * `DiagnosticsReporter.send()` is fire-and-forget: a rejected POST was only
 * logged at warn level and the report was gone. That drops precisely the
 * reports that matter most — failures CLUSTER during an outage, and an outage
 * is exactly when `POST /v1/screens/:id/diagnostics` cannot land, so a screen
 * that went dark for an hour arrived back with no evidence of what happened.
 *
 * This module is the same shape as `watchdog-storage.ts` (the existing pattern
 * for "evidence that must survive a dead channel"): a small, capped, per-URL
 * localStorage bucket, every access wrapped so a full / blocked / absent store
 * degrades to "no spool" and never throws into the render path.
 *
 * Capped at {@link DIAGNOSTICS_SPOOL_CAP} entries, OLDEST DROPPED FIRST: a
 * screen wedged offline for a week must not grow an unbounded record, and the
 * most recent failures are the ones worth keeping.
 */

/** Hard cap on spooled reports. Oldest entries are dropped past this. */
export const DIAGNOSTICS_SPOOL_CAP = 20;

/** Read the spooled reports, oldest first. Empty when absent/corrupt/blocked. */
export function readDiagnosticsSpool(): ScreenDiagnosticReport[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEYS.diagnostics);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isDiagnosticReport).slice(-DIAGNOSTICS_SPOOL_CAP);
  } catch {
    return [];
  }
}

/**
 * Append a report that failed to POST. Best-effort — a blocked store simply
 * means this failure is not recoverable later, never an exception.
 */
export function pushDiagnosticsSpool(report: ScreenDiagnosticReport): void {
  const next = readDiagnosticsSpool();
  next.push(report);
  // Drop oldest past the cap.
  const capped =
    next.length > DIAGNOSTICS_SPOOL_CAP
      ? next.slice(next.length - DIAGNOSTICS_SPOOL_CAP)
      : next;
  try {
    window.localStorage.setItem(
      STORAGE_KEYS.diagnostics,
      JSON.stringify(capped),
    );
  } catch {
    // localStorage full/blocked — the spool degrades to "not kept".
  }
}

/** Forget the spool (after a flush attempt has taken ownership of it). */
export function clearDiagnosticsSpool(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEYS.diagnostics);
  } catch {
    // ignore
  }
}

/**
 * Structural guard for a persisted report. A record written by an older
 * bundle (or hand-edited) must never reach the POST body — the API validates
 * `kind` against the enum and would 400 the whole flush.
 */
function isDiagnosticReport(value: unknown): value is ScreenDiagnosticReport {
  if (value === null || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  const kind = rec['kind'];
  if (typeof kind !== 'string') return false;
  const known: string[] = Object.values(ScreenDiagnosticKind);
  if (!known.includes(kind)) return false;
  if (typeof rec['message'] !== 'string') return false;
  if (typeof rec['ts'] !== 'string') return false;
  return true;
}
