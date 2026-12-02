import type { PlacementContent } from '@vewport/shared-types';

/**
 * Custom MIME type carrying a serialized {@link PlacementContent} during
 * an HTML5 drag from the composition library panel onto the canvas. The
 * library panel `setData`s it on dragstart; the canvas `getData`s it on
 * drop and adds a placement for that content.
 */
export const LIBRARY_DND_MIME = 'application/x-sc-placement';

export function serializePlacementContent(content: PlacementContent): string {
  return JSON.stringify(content);
}
