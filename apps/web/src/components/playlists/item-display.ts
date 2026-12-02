import type {
  Design,
  PlaylistItem,
  ResolvedComposition,
  ResolvedPlaylist,
} from '@vewport/shared-types';
import { MediaType } from '@vewport/shared-types';
import { isGapDesign } from '@/lib/designs-api';

/**
 * What the playlist editor needs to render one item row / timeline clip.
 *
 * Phase 7 removed `PlaylistItem.designId`: every item now points at a
 * Composition (`compositionId`). A "Quick add design" / gap item is wrapped
 * server-side into a single-placement auto-Composition whose name mirrors the
 * design's name (e.g. "Gap (blank)"). So the item's *display* is sourced from
 * its resolved Composition, not from a per-item design reference.
 */
export interface PlaylistItemDisplay {
  /** Human label for the item — the Composition's name, or null when it can't
   *  be resolved yet (resolved payload still loading / item just added). */
  name: string | null;
  /** True when the item is a blank "gap" slide (a one-placement composition
   *  wrapping the org's reserved gap design). Drives the dashed/hatched look. */
  isGap: boolean;
  /**
   * True when the item's resolved composition contains at least one endable
   * VIDEO placement (media kind + VIDEO mediaType — NOT an embed, which has no
   * native `ended` event). Drives the advance-control affordance: onEnd /
   * replays / maxTimeOrReplays only make sense for a video, so the UI disables
   * them (and shows a "video only" hint) when this is false. `null` while the
   * resolved composition is still loading — the UI treats that as "unknown"
   * and keeps the controls disabled until it resolves.
   */
  hasVideo: boolean | null;
  /**
   * The item's resolved composition, or null when it can't be resolved yet.
   * Feeds the row's {@link PlaylistItemThumb} so the thumbnail renders the
   * real composition (design / image / video / embed) rather than a guess.
   */
  composition: ResolvedComposition | null;
}

/**
 * Whether a resolved composition contains at least one endable VIDEO
 * placement. An embed (YouTube / generic webpage) is intentionally NOT
 * counted — it has no native `ended` event the player can wire to.
 */
function compositionHasVideo(composition: ResolvedComposition): boolean {
  return composition.placements.some(
    (p) => p.content.kind === 'media' && p.content.mediaType === MediaType.VIDEO,
  );
}

/** A composition is a "gap" wrapper when it has exactly one design placement
 *  whose design carries the reserved gap tag. */
function isGapComposition(
  composition: ResolvedComposition,
  designsById: Map<string, Design>,
): boolean {
  if (composition.placements.length !== 1) return false;
  const only = composition.placements[0];
  if (!only || only.content.kind !== 'design') return false;
  const design = designsById.get(only.content.designId);
  return design ? isGapDesign(design) : false;
}

/**
 * Index a resolved playlist by `compositionId` so the editor can look up an
 * item's composition in O(1) while rendering. The resolved payload loads
 * asynchronously and may briefly lag the (optimistic) item list, hence the
 * lookups below tolerate a miss.
 */
export function indexResolvedCompositions(
  resolved: ResolvedPlaylist | null,
): Map<string, ResolvedComposition> {
  const map = new Map<string, ResolvedComposition>();
  if (!resolved) return map;
  for (const item of resolved.items) {
    map.set(item.compositionId, item.composition);
  }
  return map;
}

/** Derive the display data for a single playlist item from its resolved
 *  composition. Falls back to a neutral, non-crashing shape when the
 *  composition isn't resolved yet. */
export function resolveItemDisplay(
  item: PlaylistItem,
  compositionsById: Map<string, ResolvedComposition>,
  designsById: Map<string, Design>,
): PlaylistItemDisplay {
  const composition = item.compositionId
    ? compositionsById.get(item.compositionId) ?? null
    : null;
  if (!composition) {
    // Unresolved: hasVideo is unknown (null) so the advance UI keeps the
    // video-only modes disabled until the resolved payload arrives.
    return { name: null, isGap: false, hasVideo: null, composition: null };
  }
  return {
    name: composition.name,
    isGap: isGapComposition(composition, designsById),
    hasVideo: compositionHasVideo(composition),
    composition,
  };
}
