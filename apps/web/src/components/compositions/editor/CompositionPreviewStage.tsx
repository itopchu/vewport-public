'use client';

import { useEffect, useRef, useState } from 'react';
import type { Composition, Placement } from '@vewport/shared-types';
import { PlacementItem } from './PlacementItem';
import { usePlacementContent } from './usePlacementContent';

interface CompositionPreviewStageProps {
  composition: Pick<Composition, 'canvasW' | 'canvasH' | 'backgroundColor'>;
  placements: Placement[];
}

/**
 * Read-only, full-render preview of a whole composition. Composites every
 * placement at its authored transform onto the fixed `canvasW × canvasH`
 * frame, then scales that frame to *contain* (fit) inside whatever box this
 * stage is dropped into — exactly the framing a screen would use.
 *
 * Faithful-render notes:
 *  - It reuses the very same {@link PlacementItem} the live composer canvas
 *    draws, in `readonly` mode: no resize handles, no selection / hover
 *    border, no pointer interaction, no snap guides. So a placement's design
 *    thumbnail / live render, media image, fit-mode object-fit, rotation,
 *    opacity, and z-order are pixel-identical to the editor — minus the chrome.
 *  - It reuses {@link usePlacementContent} so design / media references resolve
 *    the same way (and dedupe against ids the editor already fetched this
 *    session).
 *  - The whole frame is uniformly scaled, so every placement's geometry stays
 *    proportional regardless of viewport size.
 */
export function CompositionPreviewStage({
  composition,
  placements,
}: CompositionPreviewStageProps): JSX.Element {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState<number>(0);

  const { designsById, mediaById } = usePlacementContent(placements);

  // Contain-fit the canvas frame to the available box; track resizes so the
  // preview stays correct when the dialog reflows / the window changes.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const recompute = (): void => {
      const availW = el.clientWidth;
      const availH = el.clientHeight;
      if (availW <= 0 || availH <= 0) return;
      const s = Math.min(
        availW / composition.canvasW,
        availH / composition.canvasH,
      );
      setScale(s > 0 && Number.isFinite(s) ? s : 0);
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(el);
    return (): void => ro.disconnect();
  }, [composition.canvasW, composition.canvasH]);

  const ordered = [...placements].sort(
    (a, b) => a.transform.zIndex - b.transform.zIndex,
  );
  const canvas = { w: composition.canvasW, h: composition.canvasH };

  return (
    <div
      ref={boxRef}
      data-testid="composition-preview-stage"
      className="flex h-full w-full items-center justify-center overflow-hidden"
    >
      {scale > 0 && (
        <div
          className="relative shrink-0"
          style={{
            width: canvas.w * scale,
            height: canvas.h * scale,
            backgroundColor: composition.backgroundColor ?? '#0a0a0a',
          }}
        >
          {ordered.map((placement) => {
            const content = placement.content;
            const preview =
              content.kind === 'design'
                ? { design: designsById[content.designId] }
                : content.kind === 'media'
                  ? { media: mediaById[content.mediaAssetId] }
                  : undefined;
            return (
              <PlacementItem
                key={placement.id}
                placement={placement}
                scale={scale}
                selected={false}
                siblings={[]}
                canvas={canvas}
                snapEnabled={false}
                onSelect={() => undefined}
                onChange={() => undefined}
                onGuides={() => undefined}
                preview={preview}
                readonly
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
