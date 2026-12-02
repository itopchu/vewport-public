import type { Composition, Design, VideoWall } from '@vewport/shared-types';
import { env } from '@/lib/env';
import { useAdminAuthStore } from '@/stores/adminAuthStore';
import {
  createAdminVideoWallTile,
  deleteAdminVideoWallTile,
  getAdminCompositionDetail,
  getAdminDesignDetail,
  getAdminVideoWallDetail,
  listAdminOrgPlaylists,
  listAdminVideoWallTiles,
  saveAdminCompositionPlacements,
  saveAdminDesignCanvas,
  saveAdminVideoWallCanvas,
  updateAdminCompositionMeta,
  updateAdminDesignMeta,
  updateAdminVideoWallTile,
  uploadAdminDesignThumbnail,
  type AdminCompositionDetail,
  type AdminDesignDetail,
  type AdminVideoWallDetail,
} from '@/lib/admin-api';
import type {
  DesignerDataAdapter,
  DesignerFlushAuth,
} from '@/components/designer/designer-data-adapter';
import type { CompositionDataAdapter } from '@/components/compositions/editor/composition-data-adapter';
import type { VideoWallDataAdapter } from '@/components/video-walls/editor/video-wall-data-adapter';

/**
 * Map the admin detail/save payload onto the `Design` shape the shared
 * designer hooks consume. The admin endpoint does not carry every tenant
 * `Design` field (tags / animation / sample flag / creator ids are not part
 * of the admin editing surface); they are filled with inert defaults. Only
 * `id` / `name` / `width` / `height` / `canvasData` / `currentVersion` are
 * actually read by the loader + autosave, so these defaults never affect
 * behaviour — they exist purely to satisfy the shared type.
 */
function detailToDesign(d: AdminDesignDetail): Design {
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

/**
 * Build the {@link DesignerDataAdapter} the admin console uses to open ANY
 * org's design in the real designer and persist it via the admin-scoped
 * endpoints (admin token, NO `X-Org-Id`). Passing this adapter to
 * `<DesignerShell adapter={...} />` makes the otherwise-identical designer
 * load / save / flush through `/admin/designs/*` instead of the tenant
 * `/designs/*` — without impersonation and without touching the tenant path.
 *
 * The factory is stateless (just wires the admin api fns), so a caller can
 * `useMemo(() => createAdminDesignerAdapter(), [])` to keep a stable instance
 * across renders.
 */
export function createAdminDesignerAdapter(): DesignerDataAdapter {
  return {
    loadDesign: async (id: string): Promise<Design> => {
      const detail = await getAdminDesignDetail(id);
      return detailToDesign(detail);
    },
    saveCanvas: async (id, payload): Promise<Design> => {
      const detail = await saveAdminDesignCanvas(id, {
        canvasData: payload.canvasData,
        animationData: payload.animationData,
        expectedVersion: payload.expectedVersion,
      });
      return detailToDesign(detail);
    },
    updateMeta: async (id, payload): Promise<Design> => {
      const detail = await updateAdminDesignMeta(id, {
        ...(payload.name !== undefined ? { name: payload.name } : {}),
      });
      return detailToDesign(detail);
    },
    uploadThumbnail: async (id, pngBytesBase64): Promise<void> => {
      await uploadAdminDesignThumbnail(id, pngBytesBase64);
    },
    getFlushTarget: (id: string): DesignerFlushAuth | null => {
      // The best-effort unload flush uses the ADMIN token (never the tenant
      // session) and targets the admin canvas endpoint. No `X-Org-Id` — the
      // admin identity is platform-wide and the server resolves the org from
      // the design id.
      const accessToken = useAdminAuthStore.getState().accessToken;
      return {
        accessToken,
        orgId: null,
        url: `${env.apiBaseUrl}/admin/designs/${id}/canvas`,
      };
    },
  };
}

/**
 * Map the admin composition detail onto the `Composition` shape the editor
 * store consumes. The admin endpoint carries every field the editor reads
 * (`placements` / `currentVersion` / `canvasW`/`canvasH` / `name` /
 * `backgroundColor` / `audioTrack`); the few it does NOT (audio track, thumbnail
 * url, creator ids) are filled with inert defaults the editor never persists.
 */
function detailToComposition(d: AdminCompositionDetail): Composition {
  return {
    id: d.id,
    organizationId: d.organizationId,
    name: d.name,
    description: d.description,
    canvasW: d.canvasW,
    canvasH: d.canvasH,
    backgroundColor: d.backgroundColor,
    placements: d.placements,
    audioTrack: d.audioTrack ?? null,
    thumbnailUrl: null,
    status: d.status,
    currentVersion: d.currentVersion,
    isAuto: d.isAuto,
    createdById: null,
    lastEditedById: null,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

/**
 * Build the {@link CompositionDataAdapter} the admin console uses to open ANY
 * org's composition in the real composition editor and persist it via the
 * admin-scoped endpoints (admin token, NO `X-Org-Id`). Passing this adapter to
 * `<CompositionEditor adapter={...} />` makes the otherwise-identical editor
 * load + run its two-phase save through `/admin/compositions/*` instead of the
 * tenant `/compositions/*` — without impersonation and without touching the
 * tenant path. Stateless, so a caller can `useMemo` for a stable instance.
 */
export function createAdminCompositionAdapter(): CompositionDataAdapter {
  return {
    loadComposition: async (id: string): Promise<Composition> => {
      const detail = await getAdminCompositionDetail(id);
      return detailToComposition(detail);
    },
    savePlacements: async (id, payload): Promise<Composition> => {
      const detail = await saveAdminCompositionPlacements(id, {
        placements: payload.placements,
        expectedVersion: payload.expectedVersion,
      });
      return detailToComposition(detail);
    },
    updateMeta: async (id, payload): Promise<Composition> => {
      const detail = await updateAdminCompositionMeta(id, {
        ...(payload.name !== undefined ? { name: payload.name } : {}),
        ...(payload.backgroundColor !== undefined
          ? { backgroundColor: payload.backgroundColor }
          : {}),
        ...(payload.audioTrack !== undefined
          ? { audioTrack: payload.audioTrack }
          : {}),
      });
      return detailToComposition(detail);
    },
  };
}

/**
 * Map the admin video-wall detail onto the `VideoWall` shape the editor store
 * consumes. The admin endpoint carries every field the editor reads
 * (`virtualW`/`virtualH` / `zones` / `elements` / `tileCount` / `name` /
 * `organizationId`); the few it does NOT (`thumbnailUrl`, creator ids) are filled
 * with inert defaults the editor never persists — the wholesale save only writes
 * name / virtual size / the two JSONB arrays.
 */
function detailToVideoWall(d: AdminVideoWallDetail): VideoWall {
  return {
    id: d.id,
    organizationId: d.organizationId,
    name: d.name,
    virtualW: d.virtualW,
    virtualH: d.virtualH,
    zones: d.zones,
    elements: d.elements,
    tileCount: d.tileCount,
    thumbnailUrl: null,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    createdById: null,
    lastEditedById: null,
  };
}

/**
 * Build the {@link VideoWallDataAdapter} the admin console uses to open ANY org's
 * video wall in the real video-wall editor and persist it via the admin-scoped
 * endpoints (admin token, NO `X-Org-Id`). Passing this adapter to
 * `<VideoWallEditor adapter={...} />` makes the otherwise-identical editor load
 * (wall + its tiles + the org's playlists), the wholesale save, AND the
 * per-tile lifecycle (list on open, PATCH on save, create/delete) route through
 * `/admin/video-walls/*` + `/admin/orgs/:orgId/*` instead of the tenant
 * `/video-walls/*` + `/playlists` — without impersonation and without touching
 * the tenant path. Routing every referenced-content load through the admin
 * endpoints is the Increment-3c seam-leak fix: nothing here ever hits a
 * cross-org tenant `/v1/...` that would 404. The wholesale save carries only
 * name / virtual size / zones / elements — never a tile payload.
 *
 * `orgId` MUST be the wall's TRUE owning org (`detail.organizationId`), NOT the
 * URL slug — so a mismatched slug can never surface another org's playlists.
 * Stateless, so a caller can `useMemo` for a stable instance.
 */
export function createAdminVideoWallAdapter(
  orgId: string,
): VideoWallDataAdapter {
  return {
    loadVideoWall: async (id: string): Promise<VideoWall> => {
      const detail = await getAdminVideoWallDetail(id);
      return detailToVideoWall(detail);
    },
    listPlaylists: () => listAdminOrgPlaylists(orgId),
    saveVideoWall: async (id, payload): Promise<VideoWall> => {
      const detail = await saveAdminVideoWallCanvas(id, payload);
      return detailToVideoWall(detail);
    },
    tiles: {
      listTiles: (wallId) => listAdminVideoWallTiles(wallId),
      createTile: (wallId, payload) => createAdminVideoWallTile(wallId, payload),
      updateTile: (wallId, tileId, patch) =>
        updateAdminVideoWallTile(wallId, tileId, patch),
      deleteTile: (wallId, tileId) => deleteAdminVideoWallTile(wallId, tileId),
    },
  };
}
