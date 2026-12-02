'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { ApiError } from '@/lib/api-client';
import {
  getComposition,
  savePlacements,
  updateComposition,
} from '@/lib/compositions-api';
import { useCompositionsStore } from '@/stores/compositionsStore';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  useCompositionEditorStore,
} from '@/stores/compositionEditorStore';
import { formatErrorMessage } from '@/lib/utils';
import { useBreadcrumbLabel } from '@/hooks/useBreadcrumbLabel';
import { EditorDeviceGate } from '@/components/shared/editor/EditorDeviceGate';
import { CompositionToolbar } from './CompositionToolbar';
import { CompositionLibraryPanel } from './CompositionLibraryPanel';
import { CompositionCanvas } from './CompositionCanvas';
import { CompositionPropertiesPanel } from './CompositionPropertiesPanel';
import { CompositionLayersPanel } from './CompositionLayersPanel';
import { CompositionPreviewModal } from './CompositionPreviewModal';
import { CompositionShortcutsOverlay } from './CompositionShortcutsOverlay';
import type { CompositionDataAdapter } from './composition-data-adapter';
import { AdminCompositionMediaSourceProvider } from './AdminCompositionMediaSourceContext';
// The background-audio control reuses the DESIGNER's MediaPickerDialog, which
// reads the DESIGNER's AdminMediaSourceContext (a DIFFERENT context from this
// editor's own). In admin mode we must ALSO provide that context — bound to the
// same org — or the audio picker falls back to the tenant media list (401 for a
// pure-admin session). See the composition library/placement seam, which uses
// this editor's own context.
import { AdminMediaSourceProvider } from '@/components/designer/AdminMediaSourceContext';

interface CompositionEditorProps {
  id: string;
  /**
   * OPTIONAL data seam (additive). When omitted, the editor loads/saves via the
   * tenant `compositions-api` functions EXACTLY as today — no behaviour change.
   * When provided (admin console), the load + the two-phase save route through
   * the adapter, and the post-save pipeline CTAs (which deep-link to tenant
   * routes that do not exist in the admin console) are suppressed.
   */
  adapter?: CompositionDataAdapter;
  /**
   * OPTIONAL target org id for the library panel (admin mode). When set, the
   * designs/media library fetches THAT org's content through the admin endpoints
   * instead of the tenant `activeOrgId`-scoped lists. Bind to the composition's
   * TRUE org (`detail.organizationId`), not the URL slug. Omit for the tenant
   * editor.
   */
  adminContentOrgId?: string;
}

export function CompositionEditor({
  id,
  adapter,
  adminContentOrgId,
}: CompositionEditorProps): JSX.Element {
  // Dense pointer-driven editor — desktop-gated like the designer
  // (docs/MOBILE.md). The gate renders first, so no data loads on a
  // narrow client.
  return (
    <EditorDeviceGate testId="composition-device-gate">
      <AdminCompositionMediaSourceProvider orgId={adminContentOrgId ?? null}>
        {/* Also feed the DESIGNER media context so the reused MediaPickerDialog
            (background-audio picker) resolves the admin org, not the tenant. */}
        <AdminMediaSourceProvider orgId={adminContentOrgId ?? null}>
          <CompositionEditorInner id={id} adapter={adapter} />
        </AdminMediaSourceProvider>
      </AdminCompositionMediaSourceProvider>
    </EditorDeviceGate>
  );
}

function CompositionEditorInner({
  id,
  adapter,
}: CompositionEditorProps): JSX.Element {
  const t = useTranslations('compositions.editor');
  const router = useRouter();

  const load = useCompositionEditorStore((s) => s.load);
  const markSaved = useCompositionEditorStore((s) => s.markSaved);
  const reset = useCompositionEditorStore((s) => s.reset);
  const setZoom = useCompositionEditorStore((s) => s.setZoom);
  const select = useCompositionEditorStore((s) => s.select);
  const removePlacement = useCompositionEditorStore((s) => s.removePlacement);
  const composition = useCompositionEditorStore((s) => s.composition);
  const placements = useCompositionEditorStore((s) => s.placements);
  const leftPanelCollapsed = useCompositionEditorStore(
    (s) => s.leftPanelCollapsed,
  );
  const rightPanelCollapsed = useCompositionEditorStore(
    (s) => s.rightPanelCollapsed,
  );
  const upsertListItem = useCompositionsStore((s) => s.upsertComposition);

  // Surface the real composition name in the shared topbar breadcrumb
  // (and the browser tab) — "Compositions › view_bird_v03.png" — so the
  // editor never repeats the name + a back button of its own.
  useBreadcrumbLabel(composition?.name);

  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [previewOpen, setPreviewOpen] = useState<boolean>(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  // Load on mount; reset the editor store on unmount so a second
  // composition never inherits the first one's working state.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    // Admin console routes the load through the adapter (admin token, no
    // X-Org-Id); the tenant editor uses the org-scoped compositions-api.
    const loadPromise = adapter
      ? adapter.loadComposition(id)
      : getComposition(id);
    loadPromise
      .then((composition) => {
        if (cancelled) return;
        load(composition);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(formatErrorMessage(err));
        setLoading(false);
      });
    return (): void => {
      cancelled = true;
      reset();
    };
  }, [id, adapter, load, reset]);

  /** Scale the canvas frame to fit the viewport with padding. */
  const fitToView = useCallback((): void => {
    const el = viewportRef.current;
    const composition = useCompositionEditorStore.getState().composition;
    if (!el || !composition) return;
    // Slim breathing room only — the canvas should claim the viewport, not
    // sit inside a wide dead margin.
    const pad = 40;
    const availW = Math.max(1, el.clientWidth - pad);
    const availH = Math.max(1, el.clientHeight - pad);
    const z = Math.min(availW / composition.canvasW, availH / composition.canvasH);
    setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)));
  }, [setZoom]);

  // Fit once after the composition first loads.
  useEffect(() => {
    if (!loading && !loadError) {
      // Defer to next frame so the viewport has measured.
      const raf = requestAnimationFrame(() => fitToView());
      return (): void => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [loading, loadError, fitToView]);

  const save = useCallback(async (): Promise<void> => {
    const state = useCompositionEditorStore.getState();
    const composition = state.composition;
    if (!composition || saving) return;
    setSaving(true);
    // A pristine composition starts at version 1; the first placements write
    // bumps it. Capture that here so the post-save toast can lead a NEW
    // composition straight into the pipeline ("Add to a playlist" / "Use on a
    // screen") rather than leaving the operator at a dead end.
    const isFirstSave = state.currentVersion <= 1;
    try {
      // Persist metadata (name / background / audio) then placements. Only the
      // placements write bumps the version, so expectedVersion stays put. Both
      // phases route through the adapter in admin mode (admin token, no
      // X-Org-Id) and through the tenant compositions-api otherwise — the
      // ORDER (metadata first, then the version-checked placements write) is
      // identical so a 409 still surfaces from the placements phase.
      const metaPayload = {
        name: composition.name,
        backgroundColor: composition.backgroundColor,
        // null clears the track; undefined would leave it unchanged. The
        // editor always sends the current value so a cleared track persists.
        audioTrack: composition.audioTrack ?? null,
      };
      const placementsPayload = {
        placements: state.placements,
        expectedVersion: state.currentVersion,
      };
      if (adapter) {
        await adapter.updateMeta(id, metaPayload);
      } else {
        await updateComposition(id, metaPayload);
      }
      const saved = adapter
        ? await adapter.savePlacements(id, placementsPayload)
        : await savePlacements(id, placementsPayload);
      markSaved(saved);
      upsertListItem(saved);
      if (adapter) {
        // Admin console: the pipeline-CTA deep-links (/playlists, /screens) are
        // tenant routes that don't exist here. Show a plain confirmation.
        notify.success(t('toast.saved'));
      } else {
        // Surface a next-step CTA toward the pipeline. The first save of a fresh
        // composition lingers and leads with "next steps"; later saves keep the
        // quieter confirmation but still offer the shortcuts via the action.
        notify.success(t('toast.saved'), {
          description: t('toast.savedNextSteps'),
          duration: isFirstSave ? 12000 : 6000,
          action: {
            label: t('toast.addToPlaylist'),
            onClick: () => router.push('/playlists'),
          },
          cancel: {
            label: t('toast.useOnScreen'),
            onClick: () => router.push('/screens'),
          },
        });
      }
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === 'COMPOSITION_VERSION_CONFLICT') {
        notify.error(t('toast.conflict'));
      } else if (
        err instanceof ApiError &&
        err.code === 'COMPOSITION_UNRESOLVED_REFS'
      ) {
        notify.error(t('toast.unresolved'));
      } else {
        notify.error(t('toast.saveFailed', { error: formatErrorMessage(err) }));
      }
    } finally {
      setSaving(false);
    }
  }, [id, adapter, saving, markSaved, upsertListItem, t, router]);

  // Keyboard shortcuts: Cmd/Ctrl+S save, Delete remove, Escape deselect.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
        return;
      }
      if (typing) return;
      if (e.key.toLowerCase() === 'p' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setPreviewOpen((o) => !o);
        return;
      }
      if (e.key === 'Escape') {
        select(null);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const sel = useCompositionEditorStore.getState().selectedId;
        if (sel) {
          e.preventDefault();
          removePlacement(sel);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return (): void => window.removeEventListener('keydown', onKey);
  }, [save, select, removePlacement]);

  // Guard against losing unsaved work on tab close / reload.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (useCompositionEditorStore.getState().dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return (): void => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center" data-testid="composer-loading">
        <Loader2 className="h-6 w-6 animate-spin text-text-tertiary" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center" data-testid="composer-load-error">
        <p className="text-sm text-status-error">
          {t('loadError', { error: loadError })}
        </p>
      </div>
    );
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden bg-bg-primary"
      data-testid="composition-editor"
    >
      <CompositionToolbar
        saving={saving}
        onSave={() => void save()}
        onFit={fitToView}
        onPreview={() => setPreviewOpen(true)}
      />
      <div className="flex min-h-0 flex-1">
        {leftPanelCollapsed ? null : <CompositionLibraryPanel />}
        <div ref={viewportRef} className="min-w-0 flex-1">
          <CompositionCanvas />
        </div>
        {rightPanelCollapsed ? null : (
          <>
            <CompositionPropertiesPanel />
            <CompositionLayersPanel />
          </>
        )}
      </div>
      <CompositionPreviewModal
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        composition={composition}
        placements={placements}
      />
      <CompositionShortcutsOverlay />
    </div>
  );
}
