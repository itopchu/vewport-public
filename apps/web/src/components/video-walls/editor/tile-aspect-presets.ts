/**
 * Reduced aspect-ratio presets for native wall tiles (video-wall full fork).
 * Shared by the "Add tile" dialog and the tile inspector's aspect editor so
 * both surfaces offer the identical catalogue; `custom` (any integer W:H
 * within the server bounds) is rendered by the callers as an extra option.
 * Labels are i18n keys under `videoWalls.editor.tiles.presets.*`.
 */
export interface TileAspectPreset {
  /** Stable id, also the `<option>` value (the literal reduced ratio). */
  id: string;
  /** i18n label key under `videoWalls.editor.tiles.presets`. */
  labelKey: string;
  /** Aspect-ratio numerator (reduced). */
  w: number;
  /** Aspect-ratio denominator (reduced). */
  h: number;
}

export const TILE_ASPECT_PRESETS: ReadonlyArray<TileAspectPreset> = [
  { id: '16:9', labelKey: 'landscape', w: 16, h: 9 },
  { id: '9:16', labelKey: 'portrait', w: 9, h: 16 },
  { id: '4:3', labelKey: 'fourThree', w: 4, h: 3 },
  { id: '1:1', labelKey: 'square', w: 1, h: 1 },
];

/** Server bounds on each side of the reduced ratio (CreateVideoWallTileDto). */
export const TILE_ASPECT_MIN = 1;
export const TILE_ASPECT_MAX = 10000;

/** The preset id matching `w:h`, or `'custom'` when no preset matches. */
export function matchTileAspectPreset(w: number, h: number): string {
  return (
    TILE_ASPECT_PRESETS.find((p) => p.w === w && p.h === h)?.id ?? 'custom'
  );
}
