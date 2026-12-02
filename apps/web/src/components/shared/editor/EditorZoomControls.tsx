'use client';

import { useTranslations } from 'next-intl';
import { Maximize, ZoomIn, ZoomOut } from 'lucide-react';
import { EditorToolButton } from './EditorToolButton';

/** Per-button test ids so each host editor keeps its established hooks. */
export interface EditorZoomControlsTestIds {
  zoomIn?: string;
  zoomOut?: string;
  fit?: string;
  reset?: string;
  label?: string;
}

interface EditorZoomControlsProps {
  /** Current zoom as a scale factor (1 = 100%). */
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  /** Fit the artboard / content into the viewport. */
  onFit: () => void;
  /** Optional "back to 100%" action; omits the button when absent. */
  onReset?: () => void;
  testIds?: EditorZoomControlsTestIds;
}

/**
 * EditorZoomControls — the shared zoom cluster for all three canvas
 * editors: zoom-out / live percentage readout / zoom-in / fit-to-view
 * (+ optional reset-to-100%). The readout is `tabular-nums` with a
 * fixed min width so the cluster never jitters as digits change.
 */
export function EditorZoomControls({
  zoom,
  onZoomIn,
  onZoomOut,
  onFit,
  onReset,
  testIds,
}: EditorZoomControlsProps): JSX.Element {
  const t = useTranslations('editor.zoom');
  return (
    <div className="flex items-center gap-0.5">
      <EditorToolButton
        ariaLabel={t('zoomOut')}
        onClick={onZoomOut}
        data-testid={testIds?.zoomOut}
      >
        <ZoomOut className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      <span
        className="min-w-[3.25rem] text-center text-xs tabular-nums text-text-secondary"
        data-testid={testIds?.label}
      >
        {t('level', { percent: Math.round(zoom * 100) })}
      </span>
      <EditorToolButton
        ariaLabel={t('zoomIn')}
        onClick={onZoomIn}
        data-testid={testIds?.zoomIn}
      >
        <ZoomIn className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      <EditorToolButton
        ariaLabel={t('fit')}
        onClick={onFit}
        data-testid={testIds?.fit}
      >
        <Maximize className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      {onReset ? (
        <EditorToolButton
          ariaLabel={t('reset')}
          onClick={onReset}
          data-testid={testIds?.reset}
          className="w-auto px-2 text-xs font-medium tabular-nums"
        >
          100%
        </EditorToolButton>
      ) : null}
    </div>
  );
}
