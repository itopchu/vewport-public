import { Film, Image as ImageIcon, Music, type LucideIcon } from 'lucide-react';
import { MediaType } from '@vewport/shared-types';

/**
 * Catalog keys for the type-pill / type-column label across the
 * media surface. Maps the {@link MediaType} enum to the matching
 * `media.statusBadge.type*` key in
 * `apps/web/messages/{en,nl,…}.json`.
 *
 * Centralised here so MediaCard, MediaTable, and MediaPreviewModal
 * all render the same translated label without locale-unsafe
 * `.toUpperCase()` (Turkish dotted/dotless i bug).
 */
export type MediaTypeLabelKey = 'typeImage' | 'typeVideo' | 'typeAudio';

export function mediaTypeLabelKey(type: MediaType): MediaTypeLabelKey {
  switch (type) {
    case MediaType.IMAGE:
      return 'typeImage';
    case MediaType.AUDIO:
      return 'typeAudio';
    default:
      return 'typeVideo';
  }
}

/**
 * Lucide icon shown as the thumbnail fallback for an asset that has no
 * server-rendered preview (audio has no thumbnail; images/videos fall back
 * before their thumbnail loads). Audio gets a music note rather than the
 * generic image/film glyph so the library reads at a glance. Centralised so
 * MediaCard and MediaDraggable render the same icon.
 */
export function mediaTypeFallbackIcon(type: MediaType): LucideIcon {
  switch (type) {
    case MediaType.VIDEO:
      return Film;
    case MediaType.AUDIO:
      return Music;
    default:
      return ImageIcon;
  }
}
