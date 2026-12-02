'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Music, Trash2 } from 'lucide-react';
import {
  MediaType,
  type MediaAsset,
  type Placement,
  type PlacementFitMode,
  type PlacementTransform,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { Slider } from '@/components/shared/slider';
import { MediaPickerDialog } from '@/components/designer/MediaPickerDialog';
import { AudioLicenseNotice } from '@/components/designer/AudioLicenseNotice';
import { useAudioLicenseNotice } from '@/stores/uiStore';
import { useCompositionEditorStore } from '@/stores/compositionEditorStore';

const FIT_MODES: readonly PlacementFitMode[] = ['cover', 'contain', 'stretch', 'tile'];
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function NumberField({
  label,
  value,
  onCommit,
  testId,
}: {
  label: string;
  value: number;
  onCommit: (next: number) => void;
  testId: string;
}): JSX.Element {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-2xs font-medium uppercase tracking-wide text-text-tertiary">
        {label}
      </span>
      <Input
        type="number"
        defaultValue={Math.round(value)}
        key={`${testId}-${Math.round(value)}`}
        data-testid={testId}
        className="h-8 text-xs"
        onBlur={(e) => {
          const n = Number(e.target.value);
          if (!Number.isNaN(n)) onCommit(n);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
    </label>
  );
}

/**
 * Composition-level background audio control: pick an AUDIO media asset as the
 * composition's `audioTrack`, adjust its volume, or remove it. Enabling audio
 * for the first time surfaces the one-time music-licensing notice.
 */
function BackgroundAudioControl(): JSX.Element {
  const t = useTranslations('compositions.audioTrack');
  const audioTrack = useCompositionEditorStore((s) => s.composition?.audioTrack ?? null);
  const setAudioTrack = useCompositionEditorStore((s) => s.setAudioTrack);
  const [pickerOpen, setPickerOpen] = useState(false);
  const { dismissed: noticeDismissed, dismiss: dismissNotice } =
    useAudioLicenseNotice();

  const handlePicked = (asset: MediaAsset): void => {
    setAudioTrack({
      mediaAssetId: asset.id,
      volume: audioTrack?.volume ?? 1,
      loop: audioTrack?.loop ?? true,
    });
  };

  return (
    <div>
      <h3 className="mb-2 text-2xs font-semibold uppercase tracking-wide text-text-tertiary">
        {t('title')}
      </h3>
      {audioTrack ? (
        <div className="space-y-2" data-testid="composition-audio-track">
          <div className="flex items-center gap-2">
            <Music className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-xs text-text-primary">
              {t('selected')}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5"
              onClick={() => setAudioTrack(null)}
              data-testid="composition-audio-remove"
              aria-label={t('remove')}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </div>
          <Slider
            label={t('volume')}
            value={Math.round((audioTrack.volume ?? 1) * 100)}
            min={0}
            max={100}
            suffix="%"
            data-testid="composition-audio-volume"
            onCommit={(v) =>
              setAudioTrack({ ...audioTrack, volume: v / 100 })
            }
          />
          <Button
            variant="secondary"
            size="sm"
            className="h-7 w-full justify-center text-xs"
            onClick={() => setPickerOpen(true)}
            data-testid="composition-audio-change"
          >
            {t('change')}
          </Button>
          {!noticeDismissed && <AudioLicenseNotice onDismiss={dismissNotice} />}
        </div>
      ) : (
        <Button
          variant="secondary"
          size="sm"
          className="h-7 w-full justify-center text-xs"
          onClick={() => setPickerOpen(true)}
          data-testid="composition-audio-pick"
        >
          <Music className="h-3.5 w-3.5" aria-hidden />
          {t('add')}
        </Button>
      )}
      <MediaPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        mediaType={MediaType.AUDIO}
        onSelect={handlePicked}
      />
    </div>
  );
}

export function CompositionPropertiesPanel(): JSX.Element {
  const t = useTranslations('compositions.editor.properties');
  const tContent = useTranslations('compositions.editor.content');
  const composition = useCompositionEditorStore((s) => s.composition);
  const placements = useCompositionEditorStore((s) => s.placements);
  const selectedId = useCompositionEditorStore((s) => s.selectedId);
  const setTransform = useCompositionEditorStore((s) => s.setTransform);
  const setFitMode = useCompositionEditorStore((s) => s.setFitMode);
  const setOpacity = useCompositionEditorStore((s) => s.setOpacity);
  const removePlacement = useCompositionEditorStore((s) => s.removePlacement);
  const setName = useCompositionEditorStore((s) => s.setName);
  const setBackgroundColor = useCompositionEditorStore((s) => s.setBackgroundColor);

  const selected = placements.find((p) => p.id === selectedId);

  const patchTransform = (
    placement: Placement,
    patch: Partial<PlacementTransform>,
  ): void => {
    setTransform(placement.id, { ...placement.transform, ...patch });
  };

  return (
    <div
      data-tour-id="composition-properties"
      className="flex h-full w-56 shrink-0 flex-col overflow-auto border-l border-border bg-bg-secondary sm:w-60"
    >
      <h2 className="border-b border-border p-3 text-xs font-semibold uppercase tracking-wide text-text-tertiary">
        {t('title')}
      </h2>

      {!selected ? (
        <div className="space-y-4 p-3">
          <div>
            <h3 className="mb-2 text-2xs font-semibold uppercase tracking-wide text-text-tertiary">
              {t('compositionSection')}
            </h3>
            <label className="flex flex-col gap-1">
              <span className="text-2xs font-medium text-text-tertiary">{t('nameLabel')}</span>
              <Input
                value={composition?.name ?? ''}
                onChange={(e) => setName(e.target.value)}
                className="h-8 text-xs"
                data-testid="composer-name-input"
              />
            </label>
            <label className="mt-3 flex items-center justify-between gap-2">
              <span className="text-2xs font-medium text-text-tertiary">{t('backgroundLabel')}</span>
              <input
                type="color"
                value={
                  composition?.backgroundColor && HEX.test(composition.backgroundColor)
                    ? composition.backgroundColor.slice(0, 7)
                    : '#0a0a0a'
                }
                onChange={(e) => setBackgroundColor(e.target.value)}
                className="h-7 w-12 cursor-pointer rounded border border-border bg-transparent"
                data-testid="composer-bg-input"
                aria-label={t('backgroundLabel')}
              />
            </label>
          </div>
          <BackgroundAudioControl />
          <p className="text-xs text-text-tertiary">{t('noSelection')}</p>
        </div>
      ) : (
        <div className="space-y-4 p-3" data-testid="properties-placement">
          <div>
            <h3 className="mb-1 text-2xs font-semibold uppercase tracking-wide text-text-tertiary">
              {t('contentLabel')}
            </h3>
            <p className="text-sm text-text-primary">
              {tContent(selected.content.kind)}
              {selected.name ? ` · ${selected.name}` : ''}
            </p>
          </div>

          <div>
            <h3 className="mb-2 text-2xs font-semibold uppercase tracking-wide text-text-tertiary">
              {t('position')}
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <NumberField label={t('xLabel')} value={selected.transform.x} testId="prop-x" onCommit={(n) => patchTransform(selected, { x: Math.round(n) })} />
              <NumberField label={t('yLabel')} value={selected.transform.y} testId="prop-y" onCommit={(n) => patchTransform(selected, { y: Math.round(n) })} />
            </div>
          </div>

          <div>
            <h3 className="mb-2 text-2xs font-semibold uppercase tracking-wide text-text-tertiary">
              {t('size')}
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <NumberField label={t('wLabel')} value={selected.transform.w} testId="prop-w" onCommit={(n) => patchTransform(selected, { w: Math.max(1, Math.round(n)) })} />
              <NumberField label={t('hLabel')} value={selected.transform.h} testId="prop-h" onCommit={(n) => patchTransform(selected, { h: Math.max(1, Math.round(n)) })} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <NumberField label={t('rotationLabel')} value={selected.transform.rotation ?? 0} testId="prop-rotation" onCommit={(n) => patchTransform(selected, { rotation: Math.round(n) })} />
            <NumberField label={t('zIndexLabel')} value={selected.transform.zIndex} testId="prop-zindex" onCommit={(n) => patchTransform(selected, { zIndex: Math.max(0, Math.round(n)) })} />
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-2xs font-medium uppercase tracking-wide text-text-tertiary">
              {t('fitModeLabel')}
            </span>
            <Select
              value={selected.fitMode}
              onChange={(e) => setFitMode(selected.id, e.target.value as PlacementFitMode)}
              className="h-8 text-xs"
              data-testid="prop-fitmode"
            >
              {FIT_MODES.map((m) => (
                <option key={m} value={m}>
                  {t(`fit.${m}`)}
                </option>
              ))}
            </Select>
          </label>

          <Slider
            label={t('opacityLabel')}
            value={Math.round((selected.opacity ?? 1) * 100)}
            min={0}
            max={100}
            suffix="%"
            data-testid="prop-opacity"
            onCommit={(v) => setOpacity(selected.id, v / 100)}
          />

          <Button
            variant="danger"
            size="sm"
            className="w-full"
            onClick={() => removePlacement(selected.id)}
            data-testid="prop-remove"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t('remove')}
          </Button>
        </div>
      )}
    </div>
  );
}
