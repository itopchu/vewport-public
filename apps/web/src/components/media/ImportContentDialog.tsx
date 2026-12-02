'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import {
  FileText,
  Loader2,
  RotateCw,
  Sparkles,
  Upload as UploadIcon,
} from 'lucide-react';
import type {
  CanvaConnectionStatus,
  CanvaDesignSummary,
  MediaAsset,
} from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { importOfficeDeck } from '@/lib/media-api';
import {
  beginCanvaConnect,
  getCanvaStatus,
  importCanvaDesign,
  listCanvaDesigns,
} from '@/lib/canva-api';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';

interface ImportContentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fired after a successful import so the library refreshes. */
  onImported?: (asset: MediaAsset) => void;
}

const DECK_ACCEPT = '.pptx,.ppt,.odp,.pdf';

/**
 * P1a/P1b — "Import content" dialog. Two bring-your-content paths:
 *  - **Slide deck / PDF** → `POST /v1/media/office`; the converter renders
 *    per-page images into a playlist (status `processing` until done).
 *  - **Canva** → env-gated; shows "not configured", "Connect Canva", or a
 *    design picker depending on `GET /v1/canva/status`.
 *
 * A *failed* status request is never collapsed into "not configured": the
 * server answers 200 with `{ enabled: false }` when the integration is dark,
 * so anything thrown is a transport/auth failure and gets its own retryable
 * message. Reporting an outage as a missing setting sends the operator to an
 * administrator who has nothing to fix.
 */
export function ImportContentDialog({
  open,
  onOpenChange,
  onImported,
}: ImportContentDialogProps): JSX.Element {
  const t = useTranslations('media.importContent');
  const getErrorMessage = useErrorMessage();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [deckBusy, setDeckBusy] = useState(false);

  const [canva, setCanva] = useState<CanvaConnectionStatus | null>(null);
  const [canvaLoading, setCanvaLoading] = useState(false);
  const [canvaError, setCanvaError] = useState<string | null>(null);
  const [designs, setDesigns] = useState<CanvaDesignSummary[] | null>(null);
  const [importingId, setImportingId] = useState<string | null>(null);
  /** Monotonic id so a slow in-flight status reply can't clobber a newer one. */
  const statusRequestRef = useRef(0);

  const loadDesigns = useCallback(async (): Promise<void> => {
    try {
      setDesigns(await listCanvaDesigns());
    } catch (err: unknown) {
      notify.error(getErrorMessage(err));
    }
  }, [getErrorMessage]);

  const refreshCanvaStatus = useCallback(async (): Promise<void> => {
    const requestId = ++statusRequestRef.current;
    setCanvaLoading(true);
    setCanvaError(null);
    try {
      const status = await getCanvaStatus();
      if (statusRequestRef.current !== requestId) return;
      setCanva(status);
      if (status.enabled && status.connected) void loadDesigns();
    } catch (err: unknown) {
      if (statusRequestRef.current !== requestId) return;
      // Leave `canva` null — the UI must not claim a configuration state it
      // never actually read back from the server.
      setCanva(null);
      setCanvaError(
        err instanceof ApiError ? err.message : getErrorMessage(err),
      );
    } finally {
      if (statusRequestRef.current === requestId) setCanvaLoading(false);
    }
  }, [loadDesigns, getErrorMessage]);

  // Load Canva status whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    void refreshCanvaStatus();
  }, [open, refreshCanvaStatus]);

  const handleDeckPick = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setDeckBusy(true);
    try {
      const { asset } = await importOfficeDeck(file);
      notify.success(t('deckImportStarted', { name: asset.fileName }));
      onImported?.(asset);
      onOpenChange(false);
    } catch (err: unknown) {
      notify.error(err instanceof ApiError ? err.message : getErrorMessage(err));
    } finally {
      setDeckBusy(false);
    }
  };

  const handleCanvaConnect = async (): Promise<void> => {
    try {
      const { authorizeUrl } = await beginCanvaConnect();
      window.location.href = authorizeUrl;
    } catch (err: unknown) {
      notify.error(getErrorMessage(err));
    }
  };

  const handleCanvaImport = async (design: CanvaDesignSummary): Promise<void> => {
    setImportingId(design.id);
    try {
      const result = await importCanvaDesign(design.id, design.title);
      notify.success(
        result.updated
          ? t('canvaUpdated', { name: design.title })
          : t('canvaImported', { name: design.title }),
      );
      onImported?.({ id: result.mediaId } as MediaAsset);
      onOpenChange(false);
    } catch (err: unknown) {
      notify.error(err instanceof ApiError ? err.message : getErrorMessage(err));
    } finally {
      setImportingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" data-testid="import-content-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UploadIcon size={18} aria-hidden className="text-text-tertiary" />
            {t('title')}
          </DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          {/* Slide deck / PDF */}
          <section className="space-y-2">
            <h3 className="flex items-center gap-2 text-sm font-medium text-text-primary">
              <FileText size={16} aria-hidden className="text-text-tertiary" />
              {t('deckHeading')}
            </h3>
            <p className="text-xs text-text-secondary">{t('deckHint')}</p>
            <input
              ref={fileRef}
              type="file"
              accept={DECK_ACCEPT}
              className="hidden"
              data-testid="import-deck-input"
              onChange={(e) => void handleDeckPick(e)}
            />
            <Button
              variant="secondary"
              onClick={() => fileRef.current?.click()}
              disabled={deckBusy}
              data-testid="import-deck-button"
            >
              {deckBusy ? (
                <Loader2 size={16} aria-hidden className="animate-spin" />
              ) : (
                <UploadIcon size={16} aria-hidden />
              )}
              {deckBusy ? t('deckUploading') : t('deckChoose')}
            </Button>
          </section>

          <div className="h-px bg-[color:var(--border-1)]" />

          {/* Canva */}
          <section className="space-y-2">
            <h3 className="flex items-center gap-2 text-sm font-medium text-text-primary">
              <Sparkles size={16} aria-hidden className="text-text-tertiary" />
              {t('canvaHeading')}
            </h3>

            {canvaLoading && (
              <p className="flex items-center gap-2 text-xs text-text-tertiary">
                <Loader2 size={14} aria-hidden className="animate-spin" />
                {t('canvaChecking')}
              </p>
            )}

            {/* Request failed — a transport/auth problem, NOT a missing
                setting. Distinct copy plus a retry, so the operator can
                recover here instead of filing a ticket. */}
            {!canvaLoading && canvaError !== null && (
              <div className="space-y-2" data-testid="canva-status-error">
                <p className="text-xs text-status-error" role="alert">
                  {t('canvaStatusFailed', { error: canvaError })}
                </p>
                <p className="text-xs text-text-tertiary">
                  {t('canvaStatusFailedHint')}
                </p>
                <Button
                  variant="secondary"
                  onClick={() => void refreshCanvaStatus()}
                  data-testid="canva-status-retry"
                >
                  <RotateCw size={16} aria-hidden />
                  {t('canvaRetry')}
                </Button>
              </div>
            )}

            {!canvaLoading && canva && !canva.enabled && (
              <p
                className="text-xs text-text-tertiary"
                data-testid="canva-not-configured"
              >
                {t('canvaNotConfigured')}
              </p>
            )}

            {!canvaLoading && canva?.enabled && !canva.connected && (
              <div className="space-y-2">
                <p className="text-xs text-text-secondary">
                  {t('canvaConnectPrompt')}
                </p>
                <Button
                  variant="secondary"
                  onClick={() => void handleCanvaConnect()}
                  data-testid="canva-connect-button"
                >
                  <Sparkles size={16} aria-hidden />
                  {t('canvaConnect')}
                </Button>
              </div>
            )}

            {!canvaLoading && canva?.enabled && canva.connected && (
              <div className="space-y-2">
                {designs === null ? (
                  <p className="flex items-center gap-2 text-xs text-text-tertiary">
                    <Loader2 size={14} aria-hidden className="animate-spin" />
                    {t('canvaLoadingDesigns')}
                  </p>
                ) : designs.length === 0 ? (
                  <p className="text-xs text-text-tertiary">
                    {t('canvaNoDesigns')}
                  </p>
                ) : (
                  <div
                    className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto"
                    data-testid="canva-design-grid"
                  >
                    {designs.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => void handleCanvaImport(d)}
                        disabled={importingId !== null}
                        className="group flex flex-col gap-1 rounded-md border border-[color:var(--border-1)] p-2 text-left hover:border-[color:var(--accent)] disabled:opacity-60"
                      >
                        <div className="aspect-video w-full overflow-hidden rounded bg-[color:var(--surface-2)]">
                          {d.thumbnailUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={d.thumbnailUrl}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          ) : null}
                        </div>
                        <span className="flex items-center gap-1 truncate text-xs text-text-secondary">
                          {importingId === d.id && (
                            <Loader2
                              size={12}
                              aria-hidden
                              className="animate-spin"
                            />
                          )}
                          {d.title}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
