'use client';

import { useEffect, useRef } from 'react';
import { uploadThumbnail } from '@/lib/designs-api';
import {
  PREVIEW_MAX_EDGE,
  renderDesignDataToBlob,
} from '@/lib/design-preview';
import { useDesignEngine } from '@/components/designer/DesignerEngineContext';
import type { DesignerDataAdapter } from '@/components/designer/designer-data-adapter';
import { useDesignerStore } from '@/stores/designerStore';

// Short debounce so a paired screen's preview updates quickly after a save
// while still coalescing a burst of rapid autosaves into a single capture.
// An explicit Save flushes immediately (the `version` advances on each save,
// so the next `saved` transition restarts this short timer).
const CAPTURE_DEBOUNCE_MS = 800;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Unexpected FileReader result'));
        return;
      }
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Read failed'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Captures a PNG thumbnail after successful saves and enqueues it on the API.
 * Debounces so a burst of saves yields a single upload, and skips when the
 * canvas has not transitioned to `saved` since the last capture.
 *
 * `adapter` is the OPTIONAL designer data seam. Tenant designer (no adapter):
 * posts to the tenant `/designs/:id/thumbnail`, unchanged. Admin console
 * (adapter present): routes through `adapter.uploadThumbnail` (admin token, no
 * X-Org-Id) when the adapter provides it, and SKIPS the capture entirely if it
 * does not — never falling back to the tenant endpoint, which would 404 for a
 * cross-org design or eject a pure-admin session to /login.
 */
export function useThumbnailCapture(
  designId: string,
  adapter?: DesignerDataAdapter,
): void {
  const engine = useDesignEngine();
  const lastCapturedVersionRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [designId]);

  useEffect(() => {
    if (!engine) return;
    // Admin mode (adapter present) with NO admin thumbnail route → skip capture
    // entirely rather than fire a doomed tenant request. The tenant designer
    // (no adapter) and the admin adapter (which provides uploadThumbnail) both
    // proceed normally.
    if (adapter && !adapter.uploadThumbnail) return;

    const unsubscribe = useDesignerStore.subscribe((state, prev) => {
      if (state.autoSaveStatus === prev.autoSaveStatus) return;
      if (state.autoSaveStatus.kind !== 'saved') return;
      const version = state.autoSaveStatus.version;
      if (lastCapturedVersionRef.current === version) return;

      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void (async (): Promise<void> => {
          try {
            // Render the FULL artboard off-screen rather than exporting the
            // live editor canvas — that canvas is sized to the viewport and
            // carries the current zoom/pan, so `exportAsImage` on it yields a
            // cropped, wrong-aspect thumbnail (the "some previews have black
            // borders" bug). The off-screen render is the design, exactly,
            // standardised to one long-edge so every thumbnail matches.
            const blob = await renderDesignDataToBlob(engine.serialize(), {
              format: 'png',
              maxLongEdge: PREVIEW_MAX_EDGE,
            });
            const base64 = await blobToBase64(blob);
            // Admin path → admin endpoint (admin token, no X-Org-Id); tenant
            // path → the tenant endpoint, exactly as before.
            if (adapter?.uploadThumbnail) {
              await adapter.uploadThumbnail(designId, base64);
            } else {
              await uploadThumbnail(designId, base64);
            }
            lastCapturedVersionRef.current = version;
          } catch {
            // Thumbnail is best-effort — failure is logged by the API queue.
          }
        })();
      }, CAPTURE_DEBOUNCE_MS);
    });

    return () => {
      unsubscribe();
    };
  }, [engine, designId, adapter]);
}
