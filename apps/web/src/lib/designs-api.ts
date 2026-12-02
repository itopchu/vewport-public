import type {
  BulkResult,
  Design,
  DesignBulkAction,
  DesignData,
  DesignsListPage,
  DesignStatus,
  DesignVersion,
} from '@vewport/shared-types';
import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  apiPostVoid,
  apiPut,
} from './api-client';

export interface CreateDesignPayload {
  name: string;
  description?: string;
  tags?: string[];
  width: number;
  height: number;
}

export interface UpdateDesignPayload {
  name?: string;
  description?: string | null;
  tags?: string[];
}

export interface SaveCanvasPayload {
  canvasData: DesignData;
  animationData: Record<string, unknown> | null;
  expectedVersion: number;
}

export interface DuplicateDesignPayload {
  name?: string;
}

export interface SaveVersionPayload {
  changeNote?: string;
}

export interface ListDesignsParams {
  pageSize?: number;
  cursor?: string;
  status?: DesignStatus;
  search?: string;
}

export function listDesigns(params: ListDesignsParams = {}): Promise<DesignsListPage> {
  return apiGet<DesignsListPage>('/designs', {
    query: {
      pageSize: params.pageSize,
      cursor: params.cursor,
      status: params.status,
      search: params.search,
    },
  });
}

export function getDesign(id: string): Promise<Design> {
  return apiGet<Design>(`/designs/${id}`);
}

export function createDesign(payload: CreateDesignPayload): Promise<Design> {
  return apiPost<Design>('/designs', payload);
}

/**
 * Reserved tag that marks a design as the org's reusable "gap" /
 * blank slide. A playlist item pointing at a gap design renders as
 * black screen for its duration — no schema/FK/player change needed
 * because the player already renders any design (an empty canvas is
 * a black frame).
 */
export const GAP_TAG = '__gap__';

/**
 * Prefix reserved for the internal/system namespace. Any design tag (or
 * design whose internal name uses it) starting with this is plumbing the
 * platform creates for itself — e.g. the reusable `__gap__` blank slide —
 * and must never surface in the customer-facing UI.
 */
export const INTERNAL_NS_PREFIX = '__';

/** True when a tag belongs to the internal/system namespace. */
export function isInternalTag(tag: string): boolean {
  return tag.startsWith(INTERNAL_NS_PREFIX);
}

/** True when a design is the org's blank "gap" slide. */
export function isGapDesign(design: Pick<Design, 'tags'>): boolean {
  return design.tags.includes(GAP_TAG);
}

/**
 * True when a design is platform-internal plumbing (the `__gap__` blank
 * slide today, any future `__`-namespaced design) and so should be hidden
 * from the user-facing list, the design count, the empty-state logic, and
 * any design picker. Presentation-only — it does not change how the design
 * behaves, only whether the customer sees it.
 */
export function isSystemDesign(
  design: Pick<Design, 'tags' | 'name'>,
): boolean {
  return (
    design.name.startsWith(INTERNAL_NS_PREFIX) ||
    design.tags.some(isInternalTag)
  );
}

/**
 * Strip internal/system tags (e.g. `__gap__`) from a design's tag list so
 * only customer-meaningful tags render as chips / become filter values.
 */
export function visibleDesignTags(tags: readonly string[]): string[] {
  return tags.filter((tag) => !isInternalTag(tag));
}

/**
 * Lazily resolve the org's single reusable gap design. Finds an
 * existing one (any design carrying GAP_TAG) or creates it once.
 * Subsequent gap inserts reuse the same design so the library
 * isn't polluted with one blank design per gap.
 */
export async function ensureBlankDesign(): Promise<Design> {
  // Listing is cheap (pageSize cap) and the gap design, if present,
  // is among the org's designs. We can't server-side-filter by tag
  // yet, so scan the first page — orgs realistically have < 100
  // designs and the gap design is created early.
  const page = await listDesigns({ pageSize: 100 });
  const existing = page.data.find((d) => isGapDesign(d));
  if (existing) return existing;
  return createDesign({
    name: 'Gap (blank)',
    description: 'Reusable blank slide for playlist gaps.',
    tags: [GAP_TAG],
    width: 1920,
    height: 1080,
  });
}

export function updateDesign(id: string, payload: UpdateDesignPayload): Promise<Design> {
  return apiPatch<Design>(`/designs/${id}`, payload);
}

export function saveCanvas(id: string, payload: SaveCanvasPayload): Promise<Design> {
  return apiPut<Design>(`/designs/${id}/canvas`, payload);
}

export function publishDesign(id: string, payload: SaveVersionPayload): Promise<Design> {
  return apiPost<Design>(`/designs/${id}/publish`, payload);
}

export function saveVersion(id: string, payload: SaveVersionPayload): Promise<DesignVersion> {
  return apiPost<DesignVersion>(`/designs/${id}/versions`, payload);
}

export function listVersions(id: string): Promise<DesignVersion[]> {
  return apiGet<DesignVersion[]>(`/designs/${id}/versions`);
}

export function restoreVersion(id: string, versionId: string): Promise<Design> {
  return apiPost<Design>(`/designs/${id}/versions/${versionId}/restore`, {});
}

export function duplicateDesign(id: string, payload: DuplicateDesignPayload): Promise<Design> {
  return apiPost<Design>(`/designs/${id}/duplicate`, payload);
}

export function deleteDesign(id: string): Promise<void> {
  return apiDelete(`/designs/${id}`);
}

export interface BulkDesignsPayload {
  ids: string[];
  action: DesignBulkAction;
}

/**
 * Apply a bulk action to a batch of designs. Returns a per-id
 * success/failure breakdown — some ids may fail (cross-tenant, RBAC, a
 * design with no canvas that cannot be published) while the rest still
 * succeed.
 */
export function bulkDesigns(payload: BulkDesignsPayload): Promise<BulkResult> {
  return apiPost<BulkResult>('/designs/bulk', payload);
}

export function uploadThumbnail(id: string, pngBytesBase64: string): Promise<void> {
  return apiPostVoid(`/designs/${id}/thumbnail`, { pngBytesBase64 });
}
