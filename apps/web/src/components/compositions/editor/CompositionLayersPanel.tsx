'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import {
  ChevronDown,
  ChevronUp,
  ChevronsDown,
  ChevronsUp,
  Trash2,
} from 'lucide-react';
import type { Placement } from '@vewport/shared-types';
import { useCompositionEditorStore } from '@/stores/compositionEditorStore';
import { cn } from '@/lib/utils';

function placementLabel(
  placement: Placement,
  contentLabel: (kind: Placement['content']['kind']) => string,
): string {
  if (placement.name && placement.name.length > 0) return placement.name;
  return contentLabel(placement.content.kind);
}

export function CompositionLayersPanel(): JSX.Element {
  const t = useTranslations('compositions.editor.layers');
  const tContent = useTranslations('compositions.editor.content');
  const placements = useCompositionEditorStore((s) => s.placements);
  const selectedId = useCompositionEditorStore((s) => s.selectedId);
  const select = useCompositionEditorStore((s) => s.select);
  const bringForward = useCompositionEditorStore((s) => s.bringForward);
  const sendBackward = useCompositionEditorStore((s) => s.sendBackward);
  const bringToFront = useCompositionEditorStore((s) => s.bringToFront);
  const sendToBack = useCompositionEditorStore((s) => s.sendToBack);
  const removePlacement = useCompositionEditorStore((s) => s.removePlacement);

  // Top layer (highest zIndex) first.
  const ordered = useMemo(
    () => [...placements].sort((a, b) => b.transform.zIndex - a.transform.zIndex),
    [placements],
  );

  return (
    <div className="hidden h-full w-52 shrink-0 flex-col border-l border-border bg-bg-secondary 2xl:flex">
      <h2 className="border-b border-border p-3 text-xs font-semibold uppercase tracking-wide text-text-tertiary">
        {t('title')}
      </h2>
      <div className="min-h-0 flex-1 overflow-auto p-1">
        {ordered.length === 0 ? (
          <p className="p-2 text-xs text-text-tertiary">{t('empty')}</p>
        ) : (
          ordered.map((p) => (
            <div
              key={p.id}
              data-testid={`layer-${p.id}`}
              className={cn(
                'group flex items-center gap-1 rounded px-2 py-1.5 text-xs transition-colors',
                p.id === selectedId
                  ? 'bg-accent-primary-muted text-text-primary'
                  : 'text-text-secondary hover:bg-bg-tertiary',
              )}
            >
              <button
                type="button"
                onClick={() => select(p.id)}
                className="min-w-0 flex-1 truncate text-left"
                data-testid={`layer-select-${p.id}`}
              >
                {placementLabel(p, (k) => tContent(k))}
              </button>
              <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100">
                <IconBtn label={t('bringForward')} onClick={() => bringForward(p.id)}>
                  <ChevronUp className="h-3.5 w-3.5" />
                </IconBtn>
                <IconBtn label={t('sendBackward')} onClick={() => sendBackward(p.id)}>
                  <ChevronDown className="h-3.5 w-3.5" />
                </IconBtn>
                <IconBtn label={t('bringToFront')} onClick={() => bringToFront(p.id)}>
                  <ChevronsUp className="h-3.5 w-3.5" />
                </IconBtn>
                <IconBtn label={t('sendToBack')} onClick={() => sendToBack(p.id)}>
                  <ChevronsDown className="h-3.5 w-3.5" />
                </IconBtn>
                <IconBtn label={t('remove')} onClick={() => removePlacement(p.id)} danger>
                  <Trash2 className="h-3.5 w-3.5" />
                </IconBtn>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function IconBtn({
  label,
  onClick,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-bg-primary',
        danger ? 'text-status-error' : 'text-text-tertiary hover:text-text-primary',
      )}
    >
      {children}
    </button>
  );
}
