import {
  COMPOSITION_CANVAS_MAX_HEIGHT,
  COMPOSITION_CANVAS_MAX_WIDTH,
  COMPOSITION_CANVAS_MIN_HEIGHT,
  COMPOSITION_CANVAS_MIN_WIDTH,
  type MediaAsset,
  type Placement,
} from '@vewport/shared-types';
import { createComposition, savePlacements } from '@/lib/compositions-api';

/**
 * Default composition canvas used when the picked asset carries no natural
 * dimensions (e.g. a still-processing video). 1920×1080 matches the design
 * default and the most common screen panel.
 */
const FALLBACK_CANVAS_W = 1920;
const FALLBACK_CANVAS_H = 1080;

/**
 * Wrap a single Library asset in a fresh one-placement Composition so it can
 * be dropped into a playlist (a playlist item references a Composition, never
 * raw media). Mirrors the server-side "auto-wrap a design" convenience used by
 * Express-put-on-screen, but client-side because there is no `mediaId` arm on
 * `addPlaylistItem`.
 *
 * The placement is full-bleed: it fills the canvas (origin 0,0; width/height =
 * canvas) with `fitMode: 'contain'` so neither images nor videos are cropped.
 * Canvas dimensions follow the asset's aspect ratio inside the shared API
 * bounds. Extreme ratios use a padded legal canvas; contain never distorts the
 * media. Missing or invalid dimensions use the complete 1920×1080 fallback pair.
 *
 * Two round trips by design: `createComposition` returns the record (and its
 * `currentVersion`, required for the optimistic-concurrency guard) which the
 * subsequent `savePlacements` needs. Any failure rejects to the caller, which
 * surfaces the message via the editor's autosave status + toast.
 */
export async function wrapMediaInComposition(
  asset: MediaAsset,
): Promise<string> {
  let canvasW = FALLBACK_CANVAS_W;
  let canvasH = FALLBACK_CANVAS_H;
  const { width, height } = asset;
  if (
    typeof width === 'number' && typeof height === 'number' &&
    Number.isSafeInteger(width) && Number.isSafeInteger(height) &&
    width > 0 && height > 0
  ) {
    const lower = Math.max(COMPOSITION_CANVAS_MIN_WIDTH / width, COMPOSITION_CANVAS_MIN_HEIGHT / height);
    const upper = Math.min(COMPOSITION_CANVAS_MAX_WIDTH / width, COMPOSITION_CANVAS_MAX_HEIGHT / height);
    // If no single scale can meet both axes, fit the longest edge and pad the
    // shorter canvas axis. The placement keeps the source aspect with contain.
    const scale = Math.min(Math.max(1, lower), upper);
    canvasW = Math.max(COMPOSITION_CANVAS_MIN_WIDTH, Math.min(COMPOSITION_CANVAS_MAX_WIDTH, Math.round(width * scale)));
    canvasH = Math.max(COMPOSITION_CANVAS_MIN_HEIGHT, Math.min(COMPOSITION_CANVAS_MAX_HEIGHT, Math.round(height * scale)));
  }

  const composition = await createComposition({
    name: asset.originalName,
    canvasW,
    canvasH,
  });

  const placement: Placement = {
    id: globalThis.crypto.randomUUID(),
    name: asset.originalName,
    transform: { x: 0, y: 0, w: canvasW, h: canvasH, rotation: 0, zIndex: 0 },
    content: { kind: 'media', mediaAssetId: asset.id },
    fitMode: 'contain',
    opacity: 1,
  };

  const saved = await savePlacements(composition.id, {
    placements: [placement],
    expectedVersion: composition.currentVersion,
  });

  return saved.id;
}
