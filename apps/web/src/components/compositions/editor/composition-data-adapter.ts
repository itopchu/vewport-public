import type { Composition } from '@vewport/shared-types';
import type {
  SavePlacementsPayload,
  UpdateCompositionPayload,
} from '@/lib/compositions-api';

/**
 * Pluggable data layer for the composition editor.
 *
 * ADDITIVE seam (mirrors the designer's {@link DesignerDataAdapter}): when a
 * `CompositionDataAdapter` is NOT provided, the editor uses its existing tenant
 * `compositions-api` functions byte-for-byte (the default tenant behaviour is
 * unchanged). When provided, the load + the two-phase save (metadata then
 * placements) route through the adapter instead. This lets the platform-admin
 * console open ANY org's composition in the SAME editor and persist it via
 * admin-scoped endpoints — without impersonation and without changing the
 * tenant path.
 *
 * Each method returns a `Composition`-shaped object (the admin adapter maps its
 * `AdminCompositionDetail` onto this shape) so the shared editor store consumes
 * one type regardless of source. There is deliberately NO `uploadThumbnail`:
 * unlike the designer, no composition thumbnail pipeline exists, so the
 * composition editor never captures one.
 */
export interface CompositionDataAdapter {
  /** Load the full composition (incl. `placements` + `currentVersion`). */
  loadComposition: (id: string) => Promise<Composition>;
  /**
   * Replace the placements array; resolves to the updated composition (with the
   * new `currentVersion`). A version mismatch surfaces as a 409 `ApiError` with
   * code `COMPOSITION_VERSION_CONFLICT`, exactly like the tenant path.
   */
  savePlacements: (
    id: string,
    payload: SavePlacementsPayload,
  ) => Promise<Composition>;
  /**
   * Update composition metadata (name / background colour / audio track);
   * resolves to the updated composition. Runs BEFORE `savePlacements` in the
   * editor's two-phase save (only the placements write bumps the version).
   */
  updateMeta: (
    id: string,
    payload: UpdateCompositionPayload,
  ) => Promise<Composition>;
}
