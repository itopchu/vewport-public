'use client';

/**
 * useUndoableAction — Phase 4 #3 (ADR 191, `docs/UX_PROGRAM_2026-08.md`).
 *
 * Undo replaces confirmation for REVERSIBLE list-row operations: the row
 * disappears from the UI the instant the operator clicks delete (`apply`),
 * a toast offers a 6s Undo, and the real DELETE (`commit`) only fires once
 * that window lapses. Confirmation-training ("click through the dialog
 * without reading it") is what this replaces — see
 * `docs/UI_DESIGN_SYSTEM.md` §5.6 "Notification surfaces". It stays a
 * `useConfirm()` modal for anything irreversible or heavyweight (delete
 * account, clear workspace, unpair a physical screen, revoke a secret the
 * server can't show again).
 *
 * Call shape, per row:
 *
 *   const { run } = useUndoableAction();
 *   run({
 *     id: row.id,
 *     apply: () => removeRowFromCache(row.id),
 *     commit: () => api.delete(row.id),
 *     restore: () => putRowBackInCache(row),
 *     message: 'Playlist deleted',
 *     undoLabel: tCommon('undo'),
 *     errorMessage: 'Delete failed — restoring the row.',
 *     onCommitError: () => invalidateQuery(),
 *   });
 *
 * Guarantees:
 *   - Undo (before expiry) restores and NEVER calls `commit`.
 *   - Expiry calls `commit` exactly once (a `settled` flag makes the
 *     unmount/beforeunload flush and the timer mutually idempotent).
 *   - Unmount and `beforeunload` both flush every still-pending id
 *     immediately (as a real commit, not a restore) — the operator has
 *     left the page the toast lives on, so the row must not silently
 *     un-delete out from under them, and closing the tab can't leave a
 *     dangling setTimeout.
 *   - Pending undos are keyed by `id` in a Map, not a single ref, so
 *     deleting several rows inside one undo window queues independently —
 *     each gets its own timer, toast, and commit/restore pair. A second
 *     `run()` for the SAME id flushes (commits) whatever was already
 *     pending under it first, so rapid re-deletes of one row can't race.
 *   - A commit that fails after the toast is already gone still surfaces:
 *     `notify.error(errorMessage)` fires, then the caller's
 *     `onCommitError` (typically a query invalidation, so the row that
 *     failed to delete re-appears from the server's truth rather than
 *     staying optimistically removed).
 */

import { useCallback, useEffect, useRef } from 'react';
import { notify } from '@/lib/notify';

const DEFAULT_UNDO_MS = 6000;

export interface UndoableActionInput<TId extends string = string> {
  /** Stable id keying this pending undo in the internal queue. */
  id: TId;
  /** Optimistic UI change, applied synchronously before the toast shows. */
  apply: () => void;
  /** The real mutation. Runs exactly once — on expiry, or immediately on
   *  unmount / tab-close if the window hasn't lapsed yet. */
  commit: () => Promise<void>;
  /** Reverts `apply()`. Called only when the operator clicks Undo. */
  restore: () => void;
  /** Toast body, e.g. "Playlist deleted". */
  message: string;
  /** Toast Undo button label (pass `tCommon('undo')`). */
  undoLabel: string;
  /** Toast shown if `commit` rejects. */
  errorMessage: string;
  /** ms before `commit` fires. Defaults to 6000 (matches `notify.undoable`). */
  durationMs?: number;
  /** Extra recovery when `commit` fails — typically a query invalidation
   *  so the row reflects server truth instead of staying optimistically
   *  removed. Runs after the error toast. */
  onCommitError?: (error: unknown) => void;
}

export interface UseUndoableActionResult {
  /** Starts (or restarts) an undoable action for `input.id`. */
  run: (input: UndoableActionInput) => void;
}

interface PendingUndo {
  commit: () => Promise<void>;
  errorMessage: string;
  onCommitError?: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  /** Guards against a double-commit if the timer and a flush race. */
  settled: boolean;
}

export function useUndoableAction(): UseUndoableActionResult {
  const pendingRef = useRef<Map<string, PendingUndo>>(new Map());

  /** Commits (never restores) whatever is pending under `id`, exactly once. */
  const flush = useCallback((id: string): void => {
    const entry = pendingRef.current.get(id);
    if (!entry || entry.settled) return;
    entry.settled = true;
    clearTimeout(entry.timer);
    pendingRef.current.delete(id);
    entry.commit().catch((error: unknown) => {
      notify.error(entry.errorMessage);
      entry.onCommitError?.(error);
    });
  }, []);

  // Flush every still-pending id on unmount (in-app navigation away from
  // this component) and on beforeunload (tab close / reload) — in both
  // cases the toast that would offer Undo is gone or about to be, so the
  // pending delete must commit rather than silently never happening.
  useEffect(() => {
    const pending = pendingRef.current;
    const onBeforeUnload = (): void => {
      for (const id of Array.from(pending.keys())) flush(id);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return (): void => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      for (const id of Array.from(pending.keys())) flush(id);
    };
  }, [flush]);

  const run = useCallback(
    (input: UndoableActionInput): void => {
      const {
        id,
        apply,
        commit,
        restore,
        message,
        undoLabel,
        errorMessage,
        durationMs = DEFAULT_UNDO_MS,
        onCommitError,
      } = input;

      // A second delete of the SAME row inside its own undo window: commit
      // the stale pending entry first so it can never restore over the new
      // one, then proceed as a fresh undoable action.
      flush(id);

      apply();

      const timer = setTimeout(() => flush(id), durationMs);
      pendingRef.current.set(id, {
        commit,
        errorMessage,
        onCommitError,
        timer,
        settled: false,
      });

      notify.undoable(message, {
        duration: durationMs,
        action: {
          label: undoLabel,
          onClick: () => {
            const entry = pendingRef.current.get(id);
            if (!entry || entry.settled) return;
            entry.settled = true;
            clearTimeout(entry.timer);
            pendingRef.current.delete(id);
            restore();
          },
        },
      });
    },
    [flush],
  );

  return { run };
}
