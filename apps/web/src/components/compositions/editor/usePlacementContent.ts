'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Design,
  EditorEntityKind,
  MediaAsset,
  Placement,
} from '@vewport/shared-types';
import { getDesign } from '@/lib/designs-api';
import { getMedia } from '@/lib/media-api';
import {
  getAdminDesignDetail,
  getAdminMediaDetail,
  type AdminDesignDetail,
  type AdminMediaDetail,
} from '@/lib/admin-api';
import { useAdminCompositionMediaOrgId } from './AdminCompositionMediaSourceContext';

/**
 * Map the admin design/media detail onto the tenant `Design`/`MediaAsset`
 * shapes the placement previews consume. These resolved entities are READ-ONLY
 * preview inputs (canvasData / signed url / thumbnailUrl) — never persisted —
 * so fields the admin detail omits are filled with inert defaults. tsc enforces
 * completeness, so a future shared-type field surfaces here as a compile error.
 */
function adminDesignToDesign(d: AdminDesignDetail): Design {
  return {
    id: d.id,
    organizationId: d.organizationId,
    name: d.name,
    description: d.description,
    tags: [],
    width: d.width,
    height: d.height,
    status: d.status,
    thumbnailUrl: null,
    currentVersion: d.currentVersion,
    canvasData: d.canvasData,
    animationData: null,
    isSample: false,
    disabledAt: d.disabledAt,
    disabledReason: d.disabledReason,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    createdById: null,
    lastEditedById: null,
  };
}

function adminMediaToAsset(m: AdminMediaDetail): MediaAsset {
  return {
    id: m.id,
    organizationId: m.organizationId,
    fileName: m.fileName,
    originalName: m.originalName,
    mediaType: m.mediaType,
    mimeType: m.mimeType,
    fileSize: m.fileSize,
    width: m.width,
    height: m.height,
    duration: m.duration,
    url: m.url,
    thumbnailUrl: m.thumbnailUrl,
    storageKey: null,
    checksumSha256: null,
    externalUrl: m.externalUrl,
    embedProvider: null,
    streamProtocol: null,
    tags: [],
    status: m.status,
    uploadedByUserId: '',
    disabledAt: m.disabledAt,
    disabledReason: m.disabledReason,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    renditions: [],
    hlsManifestKey: null,
    transcodeStatus: 'skipped',
    embedRefreshSeconds: null,
    importSource: null,
    importRef: null,
    derivedPlaylistId: null,
  };
}

export interface PlacementContent {
  /** Resolved designs by id (for `kind:'design'` placements). */
  designsById: Record<string, Design>;
  /** Resolved media assets by id (for `kind:'media'` placements). */
  mediaById: Record<string, MediaAsset>;
  /**
   * Force a single referenced entity to be re-fetched, replacing its cached
   * copy. Used by Phase 6c external-update awareness: when a design / media an
   * open placement references is changed elsewhere, the editor calls this so
   * the preview re-resolves. Unknown / un-fetched ids are simply (re-)fetched.
   */
  refresh: (kind: EditorEntityKind, id: string) => void;
}

/**
 * Resolves the visual content a composition's placements reference so the
 * canvas can show a real preview instead of a typed icon. Designs are
 * fetched whole (the {@link Design} carries `thumbnailUrl` + `canvasData`
 * for a live-render fallback); media assets carry a signed `thumbnailUrl`
 * / `url`.
 *
 * Only placement-referenced ids are fetched — at most {@link
 * MAX_PLACEMENTS_PER_COMPOSITION} per composition — each once, then cached
 * for the editor session. A since-deleted reference simply never resolves
 * and the placement keeps its typed-icon fallback. Fetch failures are
 * swallowed per-id (a broken preview must never break the editor).
 */
export function usePlacementContent(placements: Placement[]): PlacementContent {
  const [designsById, setDesignsById] = useState<Record<string, Design>>({});
  const [mediaById, setMediaById] = useState<Record<string, MediaAsset>>({});
  // Ids already fetched or in flight — guards duplicate / repeat fetches
  // across re-renders without forcing them into render state.
  const requested = useRef<Set<string>>(new Set());

  // Admin console (non-null org) routes the design/media RESOLUTION through the
  // admin-scoped, cross-org endpoints (admin token, no X-Org-Id) so a referenced
  // design/media renders its preview — the tenant `getDesign`/`getMedia` would
  // 404 cross-org. `null` ⇒ tenant editor, unchanged.
  const adminOrgId = useAdminCompositionMediaOrgId();

  const designIds = useMemo(
    () =>
      Array.from(
        new Set(
          placements
            .map((p) => (p.content.kind === 'design' ? p.content.designId : null))
            .filter((id): id is string => id !== null),
        ),
      ),
    [placements],
  );

  const mediaIds = useMemo(
    () =>
      Array.from(
        new Set(
          placements
            .map((p) =>
              p.content.kind === 'media' ? p.content.mediaAssetId : null,
            )
            .filter((id): id is string => id !== null),
        ),
      ),
    [placements],
  );

  // Single-id fetchers, shared by the bulk effect and the `refresh` callback.
  // `force` bypasses the `requested` dedupe so an external-update re-fetch
  // replaces a cached copy.
  const fetchDesign = useCallback(
    (id: string, force: boolean): void => {
      const key = 'design:' + id;
      if (!force && requested.current.has(key)) return;
      requested.current.add(key);
      const load = adminOrgId
        ? getAdminDesignDetail(id).then(adminDesignToDesign)
        : getDesign(id);
      load
        .then((design) => setDesignsById((prev) => ({ ...prev, [id]: design })))
        .catch(() => {
          // Deleted / inaccessible → keep the typed-icon fallback. Allow a
          // later retry if the placement set changes.
          requested.current.delete(key);
        });
    },
    [adminOrgId],
  );

  const fetchMedia = useCallback(
    (id: string, force: boolean): void => {
      const key = 'media:' + id;
      if (!force && requested.current.has(key)) return;
      requested.current.add(key);
      const load = adminOrgId
        ? getAdminMediaDetail(id).then(adminMediaToAsset)
        : getMedia(id);
      load
        .then((media) => setMediaById((prev) => ({ ...prev, [id]: media })))
        .catch(() => {
          requested.current.delete(key);
        });
    },
    [adminOrgId],
  );

  // NOTE: no per-effect "cancelled" flag. Under React StrictMode (dev) the
  // effect runs setup → cleanup → setup on the same fiber; a cancelled flag
  // would discard the first in-flight fetch while the `requested` guard
  // stops the second run from retrying, so previews never load. The
  // `requested` ref dedupes; a late setState after a real unmount is a
  // harmless no-op in React 18.
  useEffect(() => {
    for (const id of designIds) fetchDesign(id, false);
    for (const id of mediaIds) fetchMedia(id, false);
  }, [designIds, mediaIds, fetchDesign, fetchMedia]);

  const refresh = useCallback(
    (kind: EditorEntityKind, id: string): void => {
      if (kind === 'design') fetchDesign(id, true);
      else if (kind === 'media') fetchMedia(id, true);
      // 'composition' is not a placement-resolved preview here — ignored.
    },
    [fetchDesign, fetchMedia],
  );

  return { designsById, mediaById, refresh };
}
