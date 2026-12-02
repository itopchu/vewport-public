'use client';

import { useState } from 'react';
import type { DesignEngine } from '@vewport/design-engine';
import { MediaType, type MediaAsset } from '@vewport/shared-types';
import { FolderOpen } from 'lucide-react';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { PropertySection, FieldRow } from './PropertySection';
import { NumberInput } from './NumberInput';
import { SelectInput } from './SelectInput';
import { readFabricNumber, readFabricString } from './element-data';
import { MediaPickerDialog } from './MediaPickerDialog';

interface ImagePropertiesSectionProps {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

const OBJECT_FIT = [
  { value: 'cover', label: 'Cover' },
  { value: 'contain', label: 'Contain' },
  { value: 'fill', label: 'Fill' },
] as const;

export function ImagePropertiesSection({
  engine,
  id,
  fabricObject,
}: ImagePropertiesSectionProps): JSX.Element {
  const [pickerOpen, setPickerOpen] = useState(false);
  const data = (fabricObject as { data?: Record<string, unknown> }).data ?? {};
  const src = readFabricString(data, 'src') ?? '';
  const objectFit =
    (readFabricString(data, 'objectFit') as
      | 'cover'
      | 'contain'
      | 'fill'
      | null) ?? 'cover';
  // Radius is persisted on `data.borderRadius` (a FabricImage neither renders
  // nor serializes top-level rx/ry), with a legacy fall-back to rx for older
  // designs authored before radius moved onto `data`.
  const borderRadius =
    readFabricNumber(data, 'borderRadius') ??
    readFabricNumber(fabricObject, 'rx') ??
    0;

  const update = (props: Record<string, unknown>): void =>
    engine.updateElementProperties(id, props);

  // Image picking hits a dedicated engine path that hydrates the fabric
  // image (loads the URL into an HTMLImageElement and re-binds it via
  // setElement). Plain `updateElementProperties` only flips our custom
  // `data.src` and leaves the FabricImage element empty, which is why
  // the canvas preview was blank and the element disappeared on reload
  // — fabric serialized an empty `src`.
  //
  // Phase 6: route through setImageSrcFromMedia so the canvas's
  // MediaUrlCache learns about the binding and refreshes the URL
  // shortly before the 1 h signed URL expires.
  //
  // Preview-tier program W3: pass the asset's optimizedVariants manifest
  // so the engine can load a right-sized display variant into the canvas
  // pixel buffer instead of the full-resolution original — the persisted
  // design data still carries the canonical `asset.url` regardless.
  const handlePicked = (asset: MediaAsset): void => {
    void engine.setImageSrcFromMedia(
      id,
      asset.id,
      asset.url,
      asset.optimizedVariants,
    );
  };

  // Same story for the manual URL field: typing a URL should hydrate
  // the image too. Debounce-by-blur (onChange fires per keystroke) by
  // only kicking off the load when the value looks like a usable URL.
  const handleSrcChange = (value: string): void => {
    if (value === src) return;
    if (/^https?:\/\//i.test(value) || value.startsWith('/')) {
      void engine.setImageSrc(id, value);
    } else {
      // Keep the in-progress text mirrored to data.src so the input
      // stays controlled while the operator finishes typing.
      update({ data: { ...data, src: value } });
    }
  };

  return (
    <>
      <PropertySection title="Image" persistKey="image">
        <FieldRow label="Source">
          <div className="flex flex-col gap-1.5">
            <Input
              value={src}
              placeholder="https://..."
              onChange={(e) => handleSrcChange(e.target.value)}
              className="h-8 font-mono text-xs"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPickerOpen(true)}
              data-testid="media-pick-button"
              className="h-7 justify-center px-2 text-xs"
            >
              <FolderOpen className="h-3 w-3" aria-hidden />
              Pick from library
            </Button>
          </div>
        </FieldRow>
        <FieldRow label="Fit">
          <SelectInput
            value={objectFit}
            options={OBJECT_FIT}
            onCommit={(v) =>
              engine.setImageFit(id, {
                objectFit: v as 'cover' | 'contain' | 'fill',
              })
            }
          />
        </FieldRow>
        <FieldRow label="Radius">
          <NumberInput
            value={Math.round(borderRadius)}
            onCommit={(v) => engine.setImageFit(id, { borderRadius: v })}
            min={0}
            suffix="px"
          />
        </FieldRow>
      </PropertySection>
      <MediaPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        mediaType={MediaType.IMAGE}
        onSelect={handlePicked}
      />
    </>
  );
}
