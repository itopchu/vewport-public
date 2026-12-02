'use client';

import { useCallback, useEffect, useRef } from 'react';
import type { Design, DesignConflictDetails } from '@vewport/shared-types';
import { ApiError } from '@/lib/api-client';
import { env } from '@/lib/env';
import { saveCanvas } from '@/lib/designs-api';
import type { DesignerDataAdapter } from '@/components/designer/designer-data-adapter';
import { useDesignEngine } from '@/components/designer/DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';
import { useDesignsStore } from '@/stores/designsStore';
import { getAuthSnapshot } from '@/stores/authStore';

// Autosave is change-driven (only scheduled from the `canvas:modified`
// listener below), never on a wall-clock timer. The debounce window is
// how long editing must be idle before a save fires; 2s churned the
// version on every brief pause, so it's widened to coalesce a burst of
// edits into a single save.
const DEBOUNCE_MS = 8000;
const RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000];

export interface UseAutoSaveResult {
  saveNow: () => Promise<void>;
}

let activeSaveNow: (() => Promise<void>) | null = null;

/**
 * Module-level accessor so non-hook consumers (keyboard shortcut handler,
 * menu bar) can trigger the active designer's save without threading a
 * ref through context. Exactly one designer shell is mounted at a time.
 */
export function triggerDesignerSaveNow(): Promise<void> {
  if (!activeSaveNow) return Promise.resolve();
  return activeSaveNow();
}

/**
 * `adapter` is the OPTIONAL data seam (additive). When omitted, every save +
 * the unload flush use the tenant functions EXACTLY as before — `saveCanvas`
 * from `designs-api` and `getAuthSnapshot()` (tenant token + org). When
 * provided (admin console), saves route through `adapter.saveCanvas` and the
 * flush uses `adapter.getFlushTarget` (admin token, no org). The tenant
 * default path is byte-for-byte unchanged.
 */
export function useAutoSave(
  designId: string,
  adapter?: DesignerDataAdapter,
): UseAutoSaveResult {
  const engine = useDesignEngine();
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const retryAttemptRef = useRef<number>(0);
  const pendingAfterFlightRef = useRef<boolean>(false);

  const setAutoSaveStatus = useDesignerStore((s) => s.setAutoSaveStatus);
  const setExpectedVersion = useDesignerStore((s) => s.setExpectedVersion);
  const markDirty = useDesignerStore((s) => s.markDirty);
  const upsertDesign = useDesignsStore((s) => s.upsertDesign);

  const clearTimers = useCallback((): void => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const performSave = useCallback(async (): Promise<void> => {
    if (!engine) return;
    // Hard block after a failed hydration: the engine holds an EMPTY canvas
    // while the server still has the design's real content — saving would
    // persist the wipe with a perfectly valid expectedVersion. Covers the
    // debounced path, retries, and saveNow()/Ctrl+S alike.
    if (useDesignerStore.getState().hydrationFailed) return;
    if (inFlightRef.current) {
      pendingAfterFlightRef.current = true;
      return;
    }

    const canvasData = engine.serialize();
    const expectedVersion = useDesignerStore.getState().expectedVersion;

    inFlightRef.current = true;
    setAutoSaveStatus({ kind: 'saving', startedAt: Date.now() });

    try {
      const payload = {
        canvasData,
        animationData: null,
        expectedVersion,
      };
      const updated: Design = adapter
        ? await adapter.saveCanvas(designId, payload)
        : await saveCanvas(designId, payload);
      retryAttemptRef.current = 0;
      setExpectedVersion(updated.currentVersion);
      upsertDesign(updated);
      markDirty(false);
      setAutoSaveStatus({
        kind: 'saved',
        at: Date.now(),
        version: updated.currentVersion,
      });
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 409) {
        const details = err.details as DesignConflictDetails | null;
        const latestVersion = details?.latestVersion ?? expectedVersion;
        setAutoSaveStatus({ kind: 'conflict', latestVersion });
        retryAttemptRef.current = 0;
      } else {
        const attempt = retryAttemptRef.current + 1;
        const delay =
          RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)] ??
          30000;
        const reason = err instanceof Error ? err.message : 'Unknown error';

        if (attempt > RETRY_DELAYS_MS.length) {
          setAutoSaveStatus({
            kind: 'error',
            message: `Save failed after ${RETRY_DELAYS_MS.length} attempts: ${reason}`,
          });
          retryAttemptRef.current = 0;
        } else {
          retryAttemptRef.current = attempt;
          setAutoSaveStatus({
            kind: 'retrying',
            attempt,
            nextAt: Date.now() + delay,
            reason,
          });
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            void performSave();
          }, delay);
        }
      }
    } finally {
      inFlightRef.current = false;
      if (pendingAfterFlightRef.current) {
        pendingAfterFlightRef.current = false;
        if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = setTimeout(() => {
          debounceTimerRef.current = null;
          void performSave();
        }, DEBOUNCE_MS);
      }
    }
  }, [
    designId,
    adapter,
    engine,
    markDirty,
    setAutoSaveStatus,
    setExpectedVersion,
    upsertDesign,
  ]);

  const scheduleSave = useCallback((): void => {
    if (retryTimerRef.current) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void performSave();
    }, DEBOUNCE_MS);
  }, [performSave]);

  useEffect(() => {
    if (!engine) return;
    const handler = (): void => {
      const state = useDesignerStore.getState();
      if (state.hydrationFailed) return;
      if (state.autoSaveStatus.kind === 'conflict') return;
      scheduleSave();
    };
    engine.on('canvas:modified', handler);
    return () => {
      engine.off('canvas:modified', handler);
    };
  }, [engine, scheduleSave]);

  // Best-effort flush when the tab is being hidden / discarded. The old
  // implementation fired `navigator.sendBeacon` on `beforeunload` against a
  // relative `/api/v1/...` path with NO Authorization header — three bugs in
  // one: (1) `beforeunload` does not fire on mobile / bfcache navigations,
  // (2) the path never matched the real API base (which already carries the
  // `/v1` segment and a distinct origin), and (3) sendBeacon cannot attach a
  // Bearer token, so the request was rejected 401 even when it did reach the
  // API. Designer edits made in the debounce window were therefore lost on
  // close. We now flush via `fetch(..., { keepalive: true })` — which keeps
  // the request alive past page teardown AND lets us set the auth headers —
  // on the two events that actually fire reliably across browsers:
  // `visibilitychange` (state === 'hidden') and `pagehide`.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!engine) return;

    const flushOnUnload = (): void => {
      // Cancel any pending debounced save so we never race it; we are about
      // to send the freshest serialized state synchronously instead.
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      // Only flush when there are genuinely unsaved edits AND we aren't
      // sitting on an unresolved conflict (re-sending a stale version would
      // just 409 again).
      const designerState = useDesignerStore.getState();
      if (!designerState.isDirty) return;
      if (designerState.hydrationFailed) return;
      if (designerState.autoSaveStatus.kind === 'conflict') return;

      // Resolve the auth + endpoint for the keepalive PUT. The tenant default
      // reads the tenant token/org from `getAuthSnapshot()` and targets the
      // tenant `/designs/:id/canvas`; an adapter (admin) supplies its own
      // token (no org) and endpoint. Behaviour is identical in the no-adapter
      // case.
      const flush = adapter
        ? adapter.getFlushTarget(designId)
        : (() => {
            const { accessToken, activeOrgId } = getAuthSnapshot();
            return {
              accessToken,
              orgId: activeOrgId,
              url: `${env.apiBaseUrl}/designs/${designId}/canvas`,
            };
          })();
      if (!flush || !flush.accessToken) return;

      try {
        const canvasData = engine.serialize();
        const payload = JSON.stringify({
          canvasData,
          animationData: null,
          expectedVersion: designerState.expectedVersion,
        });
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${flush.accessToken}`,
        };
        if (flush.orgId) {
          headers['X-Org-Id'] = flush.orgId;
        }
        // `keepalive` lets the browser complete the request after the page
        // is gone. `void` the promise: there is no event loop left to await
        // it, and any rejection here is non-actionable during teardown.
        void fetch(flush.url, {
          method: 'PUT',
          headers,
          body: payload,
          keepalive: true,
          credentials: 'omit',
        }).catch(() => {
          // Best-effort: the tab is closing, nothing to recover here.
        });
      } catch {
        // Serialization can throw if the engine is mid-teardown; the unload
        // must continue regardless.
      }
    };

    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        flushOnUnload();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flushOnUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flushOnUnload);
    };
  }, [engine, designId, adapter]);

  useEffect(() => {
    return () => {
      clearTimers();
    };
  }, [clearTimers]);

  const saveNow = useCallback(async (): Promise<void> => {
    clearTimers();
    await performSave();
  }, [clearTimers, performSave]);

  useEffect(() => {
    activeSaveNow = saveNow;
    return () => {
      if (activeSaveNow === saveNow) activeSaveNow = null;
    };
  }, [saveNow]);

  return { saveNow };
}
