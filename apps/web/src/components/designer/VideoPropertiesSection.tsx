'use client';

import { useState } from 'react';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import type { DesignEngine } from '@vewport/design-engine';
import {
  MediaType,
  detectEmbed,
  isLikelyEmbedUrl,
  type MediaAsset,
} from '@vewport/shared-types';
import { FolderOpen, Globe, Loader2 } from 'lucide-react';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Slider } from '@/components/shared/slider';
import { addEmbedMedia } from '@/lib/media-api';
import { formatErrorMessage } from '@/lib/utils';
import { useAudioLicenseNotice } from '@/stores/uiStore';
import { PropertySection, FieldRow } from './PropertySection';
import { AudioLicenseNotice } from './AudioLicenseNotice';
import { readFabricString } from './element-data';
import { MediaPickerDialog } from './MediaPickerDialog';

interface VideoPropertiesSectionProps {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

export function VideoPropertiesSection({
  engine,
  id,
  fabricObject,
}: VideoPropertiesSectionProps): JSX.Element {
  const tVideo = useTranslations('designer.video');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [converting, setConverting] = useState(false);
  const [binding, setBinding] = useState(false);
  const { dismissed: audioNoticeDismissed, dismiss: dismissAudioNotice } =
    useAudioLicenseNotice();
  const data =
    ((fabricObject as { data?: Record<string, unknown> }).data as Record<
      string,
      unknown
    >) ?? {};
  const src = readFabricString(data, 'src') ?? '';
  const autoplay = Boolean(data.autoplay);
  const loop = Boolean(data.loop);
  const muted = Boolean(data.muted);
  const volume = typeof data.volume === 'number' ? data.volume : 1;
  const isEmbed = Boolean(data.isEmbed);

  // A raw watch URL (youtube/vimeo) typed into a plain video src can't play
  // in a <video> — offer to convert it to a sandboxed embed instead.
  const suggestEmbed = !isEmbed && src.length > 0 && isLikelyEmbedUrl(src);

  // Patch both the top-level `data.*` (what this form reads) AND
  // `data.videoConfig.*` (what the renderer/player reads on every paint) so a
  // sound/poster change is honoured at playback, not just in the form state.
  const patch = (partial: Record<string, unknown>): void => {
    const prevConfig =
      (data.videoConfig as Record<string, unknown> | undefined) ?? {};
    engine.updateElementProperties(id, {
      data: {
        ...data,
        ...partial,
        videoConfig: { ...prevConfig, ...partial },
      },
    });
  };

  // Unmuting a video first-enables sound on this design — surface the
  // one-time music-licensing notice (dismissal persisted in the ui store).
  const setMuted = (next: boolean): void => {
    patch({ muted: next });
    if (!next && !audioNoticeDismissed) {
      // The Alert renders below; nothing else to do — it shows because
      // `muted` is now false and the notice has not been dismissed.
    }
  };

  // Phase 6: route the pick through the engine's media-binding API so
  // the canvas's MediaUrlCache acquires a refcount on this asset and
  // rebinds `data.src` with a fresh signed URL shortly before the 1 h
  // TTL expires. The surrounding video renderer reads `data.src` on
  // every paint, so the rebind is transparent. An EMBED asset has no bucket
  // object — flag the element as an embed and frame its external URL.
  const handlePicked = async (asset: MediaAsset): Promise<void> => {
    if (asset.mediaType === MediaType.EMBED) {
      const url = asset.externalUrl ?? asset.url;
      engine.markElementAsEmbed(id, url, asset.id);
      notify.success(tVideo('bindSuccess'));
      return;
    }
    // Capture the asset's thumbnail as the poster so the canvas/preview shows
    // a still frame instead of a black box, and remember the source media id.
    // Mirror both into data + data.videoConfig (renderer reads videoConfig).
    // Doing this BEFORE the (awaited) bind gives instant visible confirmation
    // on the canvas proxy even while the signed-URL acquisition is in flight.
    if (asset.thumbnailUrl) {
      patch({ posterUrl: asset.thumbnailUrl, mediaId: asset.id });
    } else {
      patch({ mediaId: asset.id });
    }
    setBinding(true);
    try {
      await engine.bindMediaToElement(id, asset.id, asset.url);
      notify.success(tVideo('bindSuccess'));
    } catch (err: unknown) {
      notify.error(tVideo('bindError', { message: formatErrorMessage(err) }));
    } finally {
      setBinding(false);
    }
  };

  // "Convert to embed": create an EMBED media asset from the typed URL, then
  // mark this element as an embed so the renderer frames it in an iframe.
  const handleConvertToEmbed = async (): Promise<void> => {
    const detected = detectEmbed(src);
    if (!detected) {
      notify.error(tVideo('convertInvalidUrl'));
      return;
    }
    setConverting(true);
    try {
      const asset = await addEmbedMedia(src);
      const url = asset.externalUrl ?? asset.url;
      engine.markElementAsEmbed(id, url, asset.id);
      notify.success(tVideo('convertSuccess'));
    } catch (err: unknown) {
      notify.error(tVideo('convertError', { message: formatErrorMessage(err) }));
    } finally {
      setConverting(false);
    }
  };

  return (
    <>
      <PropertySection title="Video" persistKey="video">
        <FieldRow label="Source">
          <div className="flex flex-col gap-1.5">
            <Input
              value={src}
              placeholder="https://..."
              onChange={(e) => patch({ src: e.target.value })}
              className="h-8 font-mono text-xs"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPickerOpen(true)}
              disabled={binding}
              data-testid="media-pick-button"
              className="h-7 justify-center px-2 text-xs"
            >
              {binding ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              ) : (
                <FolderOpen className="h-3 w-3" aria-hidden />
              )}
              {binding ? tVideo('bindInProgress') : tVideo('pickFromLibrary')}
            </Button>
            {isEmbed && (
              <p
                className="flex items-center gap-1 text-3xs text-text-tertiary"
                data-testid="video-embed-indicator"
              >
                <Globe className="h-3 w-3" aria-hidden />
                {tVideo('embedActive')}
              </p>
            )}
            {suggestEmbed && (
              <div
                className="flex flex-col gap-1.5 rounded-md border border-status-warning/40 bg-status-warning/10 p-2"
                data-testid="video-embed-suggestion"
              >
                <p className="text-3xs text-text-secondary">
                  {tVideo('embedWarning')}
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleConvertToEmbed()}
                  disabled={converting}
                  data-testid="video-convert-embed-button"
                  className="h-7 justify-center px-2 text-xs"
                >
                  <Globe className="h-3 w-3" aria-hidden />
                  {converting ? tVideo('convertInProgress') : tVideo('convertToEmbed')}
                </Button>
              </div>
            )}
          </div>
        </FieldRow>
        <FieldRow label="Autoplay">
          <input
            type="checkbox"
            checked={autoplay}
            onChange={(e) => patch({ autoplay: e.target.checked })}
            className="h-4 w-4"
          />
        </FieldRow>
        <FieldRow label="Loop">
          <input
            type="checkbox"
            checked={loop}
            onChange={(e) => patch({ loop: e.target.checked })}
            className="h-4 w-4"
          />
        </FieldRow>
        <FieldRow label="Muted">
          <input
            type="checkbox"
            checked={muted}
            onChange={(e) => setMuted(e.target.checked)}
            className="h-4 w-4"
            data-testid="video-muted-checkbox"
          />
        </FieldRow>
        {!muted && (
          <div className="pt-1" data-testid="video-volume-slider">
            <Slider
              label={tVideo('volume')}
              value={Math.round(volume * 100)}
              min={0}
              max={100}
              suffix="%"
              onCommit={(v) => patch({ volume: v / 100 })}
            />
          </div>
        )}
        {!muted && !audioNoticeDismissed && (
          <AudioLicenseNotice onDismiss={dismissAudioNotice} />
        )}
      </PropertySection>
      <MediaPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        mediaType={MediaType.VIDEO}
        onSelect={(asset) => void handlePicked(asset)}
      />
    </>
  );
}
