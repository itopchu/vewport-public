import { STORAGE_KEYS } from './constants';

/**
 * Render-crash reload budget (T0-3).
 *
 * The ErrorBoundary's only remedy is `window.location.reload()`, which wipes
 * ALL in-memory state — including any in-memory crash counter. A DETERMINISTIC
 * render crash (a bad design payload, a renderer regression) therefore reloads
 * a live shop-window screen every 10 seconds forever: the customer-visible
 * failure mode. This module persists the crash timestamps in the SAME per-URL
 * localStorage bucket the player uses for token/screen/config/watchdog
 * ({@link STORAGE_KEYS}), so the boundary can budget its self-heal reloads
 * exactly the way the playback watchdog budgets its own (W1 — see
 * `utils/watchdog-storage.ts` and `PlayerEngine.registerWatchdogTrip`).
 *
 * All storage access is wrapped: a full/blocked/absent localStorage degrades
 * to "no record", never a throw out of an error path that is already handling
 * a crash.
 */

/**
 * How many self-heal reloads a crashing screen may spend inside
 * {@link CRASH_BUDGET_WINDOW_MS}. Three reloads ≈ three honest chances for a
 * transient crash (a bad frame, a one-off decode failure) to clear; a fourth
 * crash within the hour is a deterministic crash — stop reloading and hold a
 * calm screen instead of reload-cycling in front of customers.
 *
 * Mirrors `PlayerEngine.WATCHDOG_TRIP_BUDGET` by design; kept as its own
 * constant because the two budgets are consumed independently (a wedged video
 * must not spend the render-crash budget, or vice-versa).
 */
export const CRASH_RELOAD_BUDGET = 3;

/** Rolling window of the reload budget; also the "clean hour" that forgets it. */
export const CRASH_BUDGET_WINDOW_MS = 60 * 60 * 1000;

/**
 * The persisted crash history: epoch-ms timestamps of recent boundary catches,
 * newest last, already pruned to the rolling window on every write.
 */
export interface CrashBudgetRecord {
  crashes: number[];
}

/** Outcome of charging one crash against the budget. */
export interface CrashBudgetVerdict {
  /** Crashes inside the rolling window INCLUDING the one just recorded. */
  count: number;
  /** False once the budget is spent — the boundary must NOT reload. */
  mayReload: boolean;
}

/** Read the persisted crash record, or null when absent/corrupt/blocked. */
export function getCrashRecord(): CrashBudgetRecord | null {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEYS.crash);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isCrashBudgetRecord(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Persist the crash record. Best-effort — a blocked store is non-fatal. */
export function setCrashRecord(record: CrashBudgetRecord): void {
  try {
    window.localStorage.setItem(STORAGE_KEYS.crash, JSON.stringify(record));
  } catch {
    // localStorage full/blocked — the budget degrades to in-memory only.
  }
}

/** Forget the crash history (clean hour elapsed / operator reset). */
export function clearCrashRecord(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEYS.crash);
  } catch {
    // ignore
  }
}

/**
 * Charge ONE render crash against the persisted budget and report whether a
 * self-heal reload is still allowed. Timestamps older than
 * {@link CRASH_BUDGET_WINDOW_MS} are dropped, so an hour without a crash
 * restores the full budget without any explicit "recovered" signal.
 *
 * Call exactly once per crash episode — the count is what stops the loop.
 */
export function registerCrash(now: number = Date.now()): CrashBudgetVerdict {
  const previous = getCrashRecord()?.crashes ?? [];
  const crashes = previous
    .filter((at) => Number.isFinite(at) && now - at <= CRASH_BUDGET_WINDOW_MS)
    .concat(now)
    // Cap the stored list: beyond the budget the exact count stops mattering,
    // and an unbounded array in localStorage is a slow leak on a 24/7 device.
    .slice(-(CRASH_RELOAD_BUDGET + 1));
  setCrashRecord({ crashes });
  return {
    count: crashes.length,
    mayReload: crashes.length <= CRASH_RELOAD_BUDGET,
  };
}

function isCrashBudgetRecord(value: unknown): value is CrashBudgetRecord {
  if (value === null || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  const crashes = rec['crashes'];
  if (!Array.isArray(crashes)) return false;
  return crashes.every(
    (at: unknown) => typeof at === 'number' && Number.isFinite(at),
  );
}
