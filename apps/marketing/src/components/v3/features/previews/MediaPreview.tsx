/**
 * Media library surface mock — a 3×2 grid of asset tiles with a usage readout.
 * Re-skinned clean: hairline `border-line` frame, `bg-bg-elevated` body, tnum
 * on the asset count / storage figures. Tile thumbnails are neutral gradient
 * placeholders (no decorative icons).
 */
import { PreviewSurface } from '@/components/v3/features/previews/PreviewSurface';

export function MediaPreview(): JSX.Element {
  const assets = [
    { kind: 'Image', label: 'Lobby hero', tag: 'lobby' },
    { kind: 'Video', label: 'Brand reel', tag: 'brand' },
    { kind: 'Image', label: 'Lunch menu', tag: 'menu' },
    { kind: 'Image', label: 'Promo Q4', tag: 'promo' },
    { kind: 'Video', label: 'How-to clip', tag: 'help' },
    { kind: 'Image', label: 'Hours', tag: 'info' },
  ] as const;

  return (
    <PreviewSurface title="Media" meta="128 assets — 5.2 GB">
      <div className="mt-4 grid grid-cols-3 gap-2 sm:gap-2.5">
        {assets.map((asset) => (
          <div key={asset.label} className="rounded-md border border-line bg-bg-inset p-2">
            <div className="aspect-video rounded bg-gradient-to-br from-bg-subtle to-bg-raised" />
            <div className="mt-2 truncate text-xs font-medium text-ink-1">{asset.label}</div>
            <div className="truncate text-xs text-ink-3">
              {asset.kind} · #{asset.tag}
            </div>
          </div>
        ))}
      </div>
    </PreviewSurface>
  );
}
