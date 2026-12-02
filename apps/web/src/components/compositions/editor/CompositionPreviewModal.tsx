'use client';

import { useTranslations } from 'next-intl';
import type { Composition, Placement } from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { CompositionPreviewStage } from './CompositionPreviewStage';

interface CompositionPreviewModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The composition metadata (canvas size, background, name) being previewed.
   * Null while the editor has not loaded yet — the modal renders nothing.
   */
  composition: Composition | null;
  /**
   * The *current* in-editor placements, so the preview reflects unsaved edits
   * (mirrors the designer's `getDesignData()` "preview current state" model).
   */
  placements: Placement[];
}

/**
 * Full-render preview of the whole composition, exactly as a screen would
 * show it. Mirrors the structure of the designer's `DesignPreviewModal`
 * (Radix Dialog, black stage, labelled close button, escape-to-close, focus
 * trap — all from the shared {@link Dialog}) but renders the *composition*
 * via the composer's own placement components ({@link CompositionPreviewStage}),
 * since the web bundle has no player CompositionRenderer.
 *
 * It is fed the live store `placements`, so opening it after a drag / resize
 * shows those unsaved edits. Read-only: no handles, no selection, no snap.
 */
export function CompositionPreviewModal({
  open,
  onOpenChange,
  composition,
  placements,
}: CompositionPreviewModalProps): JSX.Element {
  const t = useTranslations('compositions.editor.preview');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-5xl"
        data-testid="composition-preview-modal"
      >
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="relative h-[60vh] w-full overflow-hidden rounded-md border border-border bg-black">
          {composition ? (
            placements.length > 0 ? (
              <CompositionPreviewStage
                composition={composition}
                placements={placements}
              />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-text-secondary">
                {t('empty')}
              </div>
            )
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-text-tertiary">
            {composition ? composition.canvasW + ' × ' + composition.canvasH : ''}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
