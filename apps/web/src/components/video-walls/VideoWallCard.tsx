'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import { LayoutGrid, Monitor } from 'lucide-react';
import type { VideoWall } from '@vewport/shared-types';
import { Card, CardContent } from '@/components/shared/card';
import { VideoWallActionsMenu } from '@/components/video-walls/VideoWallActionsMenu';

interface VideoWallCardProps {
  layout: VideoWall;
  /** Called after a successful delete so the page can drop the row. */
  onDeleted: (id: string) => void;
  /** Called after a successful rename so the page can refresh the row. */
  onUpdated: (layout: VideoWall) => void;
}

/**
 * Collection card for one VideoWall. Shows name, canvas dimensions, zone +
 * tile counts, and the last-updated date; the card body links to the
 * layout detail route. A hover-revealed action menu offers rename
 * (inline dialog) and delete (shared confirm prompt) — the menu itself
 * is the shared `VideoWallActionsMenu`, also used by the Details-view
 * `VideoWallRow`, so the affordance is identical in both view modes.
 */
export function VideoWallCard({
  layout,
  onDeleted,
  onUpdated,
}: VideoWallCardProps): JSX.Element {
  const t = useTranslations('videoWalls.card');
  const { formatDate } = useDateFormatter();

  const zoneCount = layout.zones.length;
  const tileCount = layout.tileCount;

  return (
    <Card
      interactive
      className="group relative overflow-hidden p-0"
      data-testid="layout-card"
      data-layout-id={layout.id}
    >
      <Link
        href={`/video-walls/${layout.id}`}
        className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
        data-testid="layout-card-link"
      >
        {/* Schematic preview — the canvas aspect with zone rectangles
            sketched in. No live render here; the visual editor is a
            later slice. */}
        <div
          className="relative overflow-hidden border-b border-border bg-bg-tertiary p-4"
          aria-hidden
        >
          {/* The 16:10 letterbox frame lives INSIDE the p-4 padding so
              its content box is exactly 16:10 — the thumbnail's
              wide/tall orientation switch compares the wall aspect
              against this frame, and a padding-skewed box would make
              that threshold (and the letterbox centering) inexact. */}
          <div className="flex aspect-[16/10] items-center justify-center overflow-hidden">
            <VideoWallThumbnail layout={layout} />
          </div>
        </div>
        <CardContent className="flex flex-col gap-1.5 p-3">
          <h3
            data-testid="layout-card-name"
            className="truncate pr-7 text-sm font-semibold text-text-primary"
          >
            {layout.name}
          </h3>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-text-tertiary">
            <span className="inline-flex items-center gap-1">
              <LayoutGrid className="h-3 w-3" aria-hidden />
              {t('zoneCount', { count: zoneCount })}
            </span>
            <span aria-hidden>&middot;</span>
            <span className="inline-flex items-center gap-1">
              <Monitor className="h-3 w-3" aria-hidden />
              {t('tileCount', { count: tileCount })}
            </span>
            <span className="ml-auto whitespace-nowrap">
              {t('updated', {
                date: formatDate(layout.updatedAt),
              })}
            </span>
          </div>
        </CardContent>
      </Link>

      {/* Action menu — sits above the link, hover/focus revealed. */}
      <div className="absolute right-2 top-2">
        <VideoWallActionsMenu
          layout={layout}
          onDeleted={onDeleted}
          onUpdated={onUpdated}
        />
      </div>
    </Card>
  );
}

/** Fallback virtual-canvas dimensions for walls predating the field. */
const DEFAULT_VIRTUAL_W = 1920;
const DEFAULT_VIRTUAL_H = 1080;

/**
 * Static schematic of the layout, rendered against the wall's **virtual
 * canvas** (`virtualW × virtualH`) — the exact logical stage the player
 * composes onto. Zones and direct elements sit at their raw canvas
 * coordinates as a percentage of the virtual canvas.
 *
 * This mirrors `apps/player/.../VideoWallRenderer`: the player builds a
 * `virtualW × virtualH` stage and places every zone at `zone.rect`. By
 * using the same reference frame here — rather than the dynamic bounding
 * box of whatever items happen to be present — the schematic preserves
 * the true canvas aspect ratio and shows the same composition the player
 * renders. (Tiles live in their own table and are not part of the list
 * payload; the card badges their count instead of sketching them.)
 *
 * The thumbnail sits centered inside the card's fixed 16:10 letterbox
 * frame. Its own box carries `aspectRatio: virtualW / virtualH`, sized by
 * whichever dimension the frame constrains: walls wider than 16:10 fill
 * the frame's width (height follows the ratio), walls narrower/taller
 * fill its height (width follows). Only ONE dimension is ever definite —
 * giving both (e.g. `width: 100%` with a `max-h-full` clamp) lets the
 * clamp win over `aspect-ratio` and distorts + de-centers every
 * non-16:10 wall. With the ratio intact, the horizontal scale (`%` of
 * `virtualW`) and vertical scale (`%` of `virtualH`) are identical, so
 * no rect's own aspect ratio is distorted. Items dragged outside the
 * camera area in the editor are clipped by the container's
 * `overflow-hidden`, exactly like the player's clip div.
 *
 * Pure presentation — no interaction, no live media. With nothing on the
 * layout the card just shows a placeholder icon in the canvas-aspect box.
 */
function VideoWallThumbnail({ layout }: { layout: VideoWall }): JSX.Element {
  const virtualW = layout.virtualW || DEFAULT_VIRTUAL_W;
  const virtualH = layout.virtualH || DEFAULT_VIRTUAL_H;
  const isEmpty = layout.zones.length === 0 && layout.elements.length === 0;

  // Which frame dimension constrains the thumbnail. The frame is exactly
  // 16:10 (enforced by the card's inner letterbox wrapper), so a wall at
  // or above that ratio is width-bound and anything taller is
  // height-bound; the free dimension stays `auto` and derives from
  // `aspect-ratio` — never give both, or the max-* clamps break the ratio.
  const wide = virtualW / virtualH >= 16 / 10;
  const frameFit: React.CSSProperties = {
    aspectRatio: `${virtualW} / ${virtualH}`,
    width: wide ? '100%' : 'auto',
    height: wide ? 'auto' : '100%',
  };

  if (isEmpty) {
    return (
      <div
        className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden rounded border border-border bg-bg-secondary"
        style={frameFit}
      >
        <LayoutGrid className="h-6 w-6 text-text-tertiary" aria-hidden />
      </div>
    );
  }

  return (
    <div
      className="relative max-h-full max-w-full overflow-hidden rounded border border-border bg-bg-secondary"
      style={frameFit}
    >
      {layout.zones.map((zone) => (
        <div
          key={zone.id}
          className="absolute rounded-sm border border-accent-primary/50 bg-accent-primary/10"
          style={{
            left: `${(zone.rect.x / virtualW) * 100}%`,
            top: `${(zone.rect.y / virtualH) * 100}%`,
            width: `${(zone.rect.w / virtualW) * 100}%`,
            height: `${(zone.rect.h / virtualH) * 100}%`,
          }}
        />
      ))}
      {/* Direct elements paint above zones — the same stacking the editor
          canvas and the player use. */}
      {layout.elements.map((element) => (
        <div
          key={element.id}
          className="absolute rounded-sm border border-border bg-bg-elevated/70"
          style={{
            left: `${(element.rect.x / virtualW) * 100}%`,
            top: `${(element.rect.y / virtualH) * 100}%`,
            width: `${(element.rect.w / virtualW) * 100}%`,
            height: `${(element.rect.h / virtualH) * 100}%`,
          }}
        />
      ))}
    </div>
  );
}
