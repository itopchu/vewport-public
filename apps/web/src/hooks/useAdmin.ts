'use client';

/**
 * TanStack-Query hooks for the SUPER_ADMIN console (`/admin`).
 *
 * Part of the P1 #1 web-dashboard migration off the
 * `useEffect`-+-`useState` fetch pattern. The admin cluster is special:
 * its data is **platform-wide**, not org-scoped, so — unlike every other
 * cluster — the query keys deliberately DO NOT include `activeOrgId`.
 * An org switch must NOT invalidate the platform-admin caches, and the
 * `queryClient.clear()` wired into `DashboardShell` on org switch is a
 * superset that still resets them on a full session change.
 *
 * Every endpoint behind these hooks is gated by the API's
 * `SystemRoleGuard`; the page-level SUPER_ADMIN check in `admin/page.tsx`
 * keeps non-admins from ever mounting the consuming components.
 *
 * Reads use `useQuery` / `useInfiniteQuery`; writes use `useMutation`
 * with cache invalidation on success. UI state (filters, drafts,
 * pagination cursors) stays in the consuming components.
 */

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  OrgPlan,
  type AdminAccountSummary,
  type AdminScreenCurrentContent,
  type MediaAsset,
  type MediaType,
  type ModerationStateResponse,
  type ModerationTargetType,
  type PlatformAuditAction,
  type PlatformAuditLogPage,
} from '@vewport/shared-types';
import {
  createAdminAccount,
  disableAdminAccount,
  enableAdminAccount,
  listAdminAccounts,
  type CreateAdminAccountPayload,
} from '@/lib/admin-auth-api';
import {
  addAdminPlaylistItem,
  assignAdminScreenGroup,
  assignAdminScreenPlaylist,
  disableAdminDesign,
  disableAdminMedia,
  disableAdminScreen,
  disableAdminUser,
  downgradeAdminOrg,
  enableAdminDesign,
  enableAdminMedia,
  enableAdminScreen,
  enableAdminUser,
  getAdminCompositionDetail,
  getAdminDesignDetail,
  getAdminMediaDetail,
  getAdminOrgs,
  getAdminOrgSummary,
  getAdminPlaylistDetail,
  getAdminRecordingDetail,
  getAdminScreenCurrentContent,
  getAdminScreenDetail,
  getAdminScreenProofOfPlay,
  getAdminUsers,
  getAdminUsersForPicker,
  getAdminVideoWallDetail,
  getPlanLimits,
  getRetentionDays,
  listAdminOrgMediaAssets,
  listAuditLog,
  removeAdminPlaylistItem,
  reorderAdminPlaylistItems,
  setAdminScreenEmergencyOverride,
  setAdminOrgFreePeriod,
  suspendAdminOrg,
  unsuspendAdminOrg,
  updateAdminPlaylist,
  updateAdminPlaylistItem,
  updateAdminScreen,
  updatePlanLimits,
  updateRetentionDays,
  type AdminCompositionDetail,
  type AdminContentPage,
  type AdminDesignDetail,
  type AdminListParams,
  type AdminMediaDetail,
  type AdminAddPlaylistItemPayload,
  type AdminOrgSummary,
  type AdminOrgSummaryWithCounts,
  type AdminPlaylistDetail,
  type AdminProofOfPlayPage,
  type AdminUpdatePlaylistItemPayload,
  type AdminUpdatePlaylistPayload,
  type AdminProofOfPlayParams,
  type AdminRecordingDetail,
  type AdminScreenDetail,
  type AdminUpdateScreenPayload,
  type AdminUserAccountRow,
  type AdminUserSummary,
  type AdminVideoWallDetail,
  type PlanLimits,
  type PlanLimitsMap,
  type AdminGlobalFontRow,
  listGlobalFonts,
  promoteFontToGlobal,
  demoteGlobalFont,
} from '@/lib/admin-api';

/**
 * Query-key factory for the admin cluster. NOTE: no `activeOrgId` — the
 * admin console is platform-wide (see the file header).
 */
export const adminKeys = {
  all: ['admin'] as const,
  /** Plan-limit map (one row per `OrgPlan`). */
  planLimits: () => [...adminKeys.all, 'plan-limits'] as const,
  /** Global recording-retention window (in days). */
  retentionDays: () => [...adminKeys.all, 'retention-days'] as const,
  /** Platform-admin accounts (staff directory). */
  adminAccounts: () => [...adminKeys.all, 'admin-accounts'] as const,
  /** Org picker for the content-tab filter bar. */
  orgs: () => [...adminKeys.all, 'orgs'] as const,
  /** Cross-org user roster (governance Users tab) — ban state per row. */
  users: () => [...adminKeys.all, 'users'] as const,
  /** Root key for the platform (SUPER_ADMIN) audit-log listing. */
  auditLog: () => [...adminKeys.all, 'audit-log'] as const,
  /** Global (platform-promoted) fonts — ADR 185. */
  globalFonts: () => [...adminKeys.all, 'global-fonts'] as const,
  /**
   * One filtered, keyset-paginated audit-log listing. The action / actor
   * filters are part of the key so distinct filter combinations cache
   * independently (mirrors `contentList`).
   */
  auditLogList: (filters: AdminAuditLogFilters) =>
    [...adminKeys.auditLog(), filters] as const,
  /**
   * User picker for the content-tab filter bar. Scoped by the selected
   * org id (`''` means "all orgs") so changing the org re-fetches.
   */
  usersPicker: (orgId: string) => [...adminKeys.all, 'users-picker', orgId] as const,
  /** Root key for one cross-org content listing (media, designs, …). */
  content: (section: string) => [...adminKeys.all, 'content', section] as const,
  /**
   * One filtered, cursor-paginated content listing. Filters are part of
   * the key so distinct filter combinations cache independently.
   */
  contentList: (section: string, filters: AdminContentListFilters) =>
    [...adminKeys.content(section), filters] as const,
  /** Screen-inspector now-playing snapshot for one screen. */
  screenContent: (screenId: string) =>
    [...adminKeys.all, 'screen-content', screenId] as const,
  /** Screen-inspector proof-of-play window for one screen. */
  screenProofOfPlay: (screenId: string, params: AdminProofOfPlayParams) =>
    [...adminKeys.all, 'screen-proof-of-play', screenId, params] as const,
  /**
   * One cross-org single-item detail (the read-only viewer payload). The
   * `kind` discriminates the entity type so the seven viewers cache
   * independently; `id` is the item id.
   */
  detail: (kind: string, id: string) =>
    [...adminKeys.all, 'detail', kind, id] as const,
  /** One org's drill-down header (summary + per-type content counts). */
  orgSummary: (orgId: string) =>
    [...adminKeys.all, 'org-summary', orgId] as const,
  /**
   * One page of signed media assets for the admin designer's media picker,
   * scoped to a target org + media-type + search. Platform-wide cluster, so
   * the key omits `activeOrgId` (the org is part of the key already).
   */
  orgMediaAssets: (
    orgId: string,
    mediaType: MediaType | 'all',
    search: string,
  ) => [...adminKeys.all, 'org-media-assets', orgId, mediaType, search] as const,
} as const;

// ============================================================
// Cross-org content listings (cursor-paginated, read-only)
// ============================================================

/** The user-facing filters that drive a content listing. */
export interface AdminContentListFilters {
  orgId?: string;
  userId?: string;
  q?: string;
  /** ISO-8601 lower bound (inclusive) on `createdAt`. */
  dateFrom?: string;
  /** ISO-8601 upper bound (exclusive) on `createdAt`. */
  dateTo?: string;
}

/** A `fetchPage` matching `admin-api`'s `list*` signature. */
export type AdminContentFetcher<TRow> = (
  params: AdminListParams,
) => Promise<AdminContentPage<TRow>>;

/**
 * Cursor-paginated listing for one admin content section
 * (media / designs / video-walls / playlists / screens).
 *
 * The API issues an opaque `nextCursor`; `useInfiniteQuery` walks it via
 * `getNextPageParam`. The consuming tab decides how many pages to keep
 * visible — for the one-page-at-a-time admin table it reads the page at
 * its tracked index out of `data.pages`.
 *
 * @param section  Stable cache discriminator (the tab's `sectionKey`).
 * @param fetchPage One of `admin-api`'s `list*` wrappers.
 * @param filters  Org / user / search filters (also part of the key).
 */
export function useAdminContentList<TRow>(
  section: string,
  fetchPage: AdminContentFetcher<TRow>,
  filters: AdminContentListFilters,
): UseInfiniteQueryResult<
  { pages: AdminContentPage<TRow>[]; pageParams: Array<string | undefined> },
  Error
> {
  return useInfiniteQuery({
    queryKey: adminKeys.contentList(section, filters),
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      fetchPage({
        orgId: filters.orgId === undefined || filters.orgId === '' ? undefined : filters.orgId,
        userId:
          filters.userId === undefined || filters.userId === '' ? undefined : filters.userId,
        q: filters.q === undefined || filters.q === '' ? undefined : filters.q,
        dateFrom:
          filters.dateFrom === undefined || filters.dateFrom === ''
            ? undefined
            : filters.dateFrom,
        dateTo:
          filters.dateTo === undefined || filters.dateTo === ''
            ? undefined
            : filters.dateTo,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage: AdminContentPage<TRow>): string | undefined =>
      lastPage.hasMore && lastPage.nextCursor !== null ? lastPage.nextCursor : undefined,
    staleTime: 30_000,
  });
}

// ============================================================
// Platform (SUPER_ADMIN) audit log (keyset-paginated, read-only)
// ============================================================

/** Server-side filters that drive the audit-log listing. */
export interface AdminAuditLogFilters {
  /** Restrict to a single platform audit action. */
  action?: PlatformAuditAction;
  /** Case-insensitive substring match against the actor email snapshot. */
  actorEmail?: string;
}

/** Page size requested per audit-log page. */
const AUDIT_LOG_PAGE_SIZE = 50;

/**
 * Keyset-paginated, newest-first listing of the platform (SUPER_ADMIN)
 * audit log. Like the rest of the admin cluster the query key deliberately
 * omits `activeOrgId` — the audit trail is platform-wide (see the file
 * header). The API issues an opaque `nextCursor`; `useInfiniteQuery` walks
 * it via `getNextPageParam`, accumulating one page per "Load more" click.
 *
 * @param filters Action / actor-email filters (also part of the key, so a
 *                filter change is a fresh listing rather than an append).
 */
export function useAuditLog(
  filters: AdminAuditLogFilters,
): UseInfiniteQueryResult<
  { pages: PlatformAuditLogPage[]; pageParams: Array<string | undefined> },
  Error
> {
  return useInfiniteQuery({
    queryKey: adminKeys.auditLogList(filters),
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      listAuditLog({
        limit: AUDIT_LOG_PAGE_SIZE,
        cursor: pageParam,
        action: filters.action,
        actorEmail:
          filters.actorEmail === undefined || filters.actorEmail === ''
            ? undefined
            : filters.actorEmail,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage: PlatformAuditLogPage): string | undefined =>
      lastPage.nextCursor !== null ? lastPage.nextCursor : undefined,
    staleTime: 30_000,
  });
}

// ============================================================
// Filter-bar pickers
// ============================================================

/**
 * Org picker options for the content-tab filter bar. The optional `search`
 * is sent server-side (the API q-filters + caps at 200) so the picker can
 * find any org past the first 200 by typing — the key includes `search` so
 * each query string caches independently.
 */
export function useAdminOrgs(
  search?: string,
): UseQueryResult<AdminOrgSummary[], Error> {
  return useQuery({
    queryKey: [...adminKeys.orgs(), search ?? ''] as const,
    queryFn: () => getAdminOrgs(search ? { q: search } : {}),
    staleTime: 30_000,
  });
}

/**
 * User picker options for the content-tab filter bar, optionally scoped
 * to one org (`''` = all orgs). The optional `search` is sent server-side
 * (the API q-filters + caps at 200) so the picker can find any user past
 * the first 200 by typing. Always enabled — the empty-org case is a valid
 * platform-wide listing.
 */
export function useAdminUsersForPicker(
  orgId: string,
  search?: string,
): UseQueryResult<AdminUserSummary[], Error> {
  return useQuery({
    queryKey: [...adminKeys.usersPicker(orgId), search ?? ''] as const,
    queryFn: () =>
      getAdminUsersForPicker({
        ...(orgId === '' ? {} : { orgId }),
        ...(search ? { q: search } : {}),
      }),
    staleTime: 30_000,
  });
}

// ============================================================
// Settings tab — plan limits
// ============================================================

/** The full plan-limit map (one entry per `OrgPlan`). */
export function usePlanLimits(): UseQueryResult<PlanLimitsMap, Error> {
  return useQuery({
    queryKey: adminKeys.planLimits(),
    queryFn: () => getPlanLimits(),
    staleTime: 30_000,
  });
}

/** Variables for {@link useUpdatePlanLimits}. */
export interface UpdatePlanLimitsVars {
  plan: OrgPlan;
  patch: Partial<PlanLimits>;
}

/**
 * Persist a single plan's limit overrides. The API returns the full
 * updated map, which we both invalidate (for any other reader) and write
 * straight into the cache so the editing tab reflects the save without a
 * round-trip flicker.
 */
export function useUpdatePlanLimits(): UseMutationResult<
  PlanLimitsMap,
  Error,
  UpdatePlanLimitsVars
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ plan, patch }: UpdatePlanLimitsVars) => updatePlanLimits(plan, patch),
    onSuccess: (next: PlanLimitsMap) => {
      qc.setQueryData(adminKeys.planLimits(), next);
      void qc.invalidateQueries({ queryKey: adminKeys.planLimits() });
    },
  });
}

// ============================================================
// Settings tab — recording retention window
// ============================================================

/** Global recording-retention window, in days. */
export function useRetentionDays(): UseQueryResult<{ days: number }, Error> {
  return useQuery({
    queryKey: adminKeys.retentionDays(),
    queryFn: () => getRetentionDays(),
    staleTime: 30_000,
  });
}

/** Persist the global recording-retention window. */
export function useUpdateRetentionDays(): UseMutationResult<
  { days: number },
  Error,
  number
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (days: number) => updateRetentionDays(days),
    onSuccess: (next: { days: number }) => {
      qc.setQueryData(adminKeys.retentionDays(), next);
      void qc.invalidateQueries({ queryKey: adminKeys.retentionDays() });
    },
  });
}

// ============================================================
// Workstream E — platform moderation (inspect + takedown)
// ============================================================

/** Variables for {@link useModerationAction}. */
export interface ModerationActionVars {
  targetType: ModerationTargetType;
  id: string;
  /** `disable` = take down / suspend, `enable` = restore / unsuspend. */
  mode: 'disable' | 'enable';
  /** Required when `mode === 'disable'`; optional on enable. */
  reason?: string;
}

/** Maps a content section back to the admin list query key it lives in. */
const MODERATION_SECTION: Record<'media' | 'design' | 'screen', string> = {
  media: 'media',
  design: 'designs',
  screen: 'screens',
};

/**
 * One mutation for every moderation endpoint: disable/enable × media / design /
 * screen, suspend/unsuspend the org, AND globally disable/enable a user (the
 * platform-wide ban). On success the affected admin content listing, the org
 * picker (suspension badges), the user roster (ban badges), the
 * screen-inspector snapshot, and the platform audit log are invalidated so
 * every admin surface re-renders from the source of truth.
 */
export function useModerationAction(): UseMutationResult<
  ModerationStateResponse,
  Error,
  ModerationActionVars
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ targetType, id, mode, reason }: ModerationActionVars) => {
      switch (targetType) {
        case 'media':
          return mode === 'disable'
            ? disableAdminMedia(id, reason ?? '')
            : enableAdminMedia(id, reason);
        case 'design':
          return mode === 'disable'
            ? disableAdminDesign(id, reason ?? '')
            : enableAdminDesign(id, reason);
        case 'screen':
          return mode === 'disable'
            ? disableAdminScreen(id, reason ?? '')
            : enableAdminScreen(id, reason);
        case 'org':
          return mode === 'disable'
            ? suspendAdminOrg(id, reason ?? '')
            : unsuspendAdminOrg(id, reason);
        case 'user':
          return mode === 'disable'
            ? disableAdminUser(id, reason ?? '')
            : enableAdminUser(id, reason);
      }
    },
    onSuccess: (_result: ModerationStateResponse, vars: ModerationActionVars) => {
      if (vars.targetType === 'org') {
        // Suspension changes the org picker rows AND every content row's
        // org context — refresh all admin content listings.
        void qc.invalidateQueries({ queryKey: adminKeys.orgs() });
        void qc.invalidateQueries({ queryKey: [...adminKeys.all, 'content'] });
      } else if (vars.targetType === 'user') {
        // A ban toggle only changes the user roster's badge state.
        void qc.invalidateQueries({ queryKey: adminKeys.users() });
      } else {
        void qc.invalidateQueries({
          queryKey: adminKeys.content(MODERATION_SECTION[vars.targetType]),
        });
      }
      if (vars.targetType === 'screen') {
        void qc.invalidateQueries({ queryKey: adminKeys.screenContent(vars.id) });
      }
      // Every moderation action writes a platform audit entry.
      void qc.invalidateQueries({ queryKey: adminKeys.auditLog() });
    },
  });
}

/** Page size requested per governance Users-tab page. */
const ADMIN_USERS_PAGE_SIZE = 50;

/**
 * The cross-org user roster (governance Users tab), with per-row global-ban
 * state. Keyset-paginated newest-first — `useInfiniteQuery` walks the opaque
 * `nextCursor`, accumulating one page per "Load more" click — so an admin can
 * browse the whole roster past the old 200 cap. Optional case-insensitive
 * search composes with the cursor (a search change is a fresh listing because
 * `search` is part of the key). Platform-wide, so the key omits `activeOrgId`
 * like the rest of the admin cluster. The moderation `onSuccess` invalidates
 * `adminKeys.users()` (a prefix of this key) so a ban toggle re-fetches here.
 */
export function useAdminUsers(
  search: string,
): UseInfiniteQueryResult<
  {
    pages: AdminContentPage<AdminUserAccountRow>[];
    pageParams: Array<string | undefined>;
  },
  Error
> {
  return useInfiniteQuery({
    queryKey: [...adminKeys.users(), search] as const,
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      getAdminUsers({
        ...(search === '' ? {} : { q: search }),
        pageSize: ADMIN_USERS_PAGE_SIZE,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (
      lastPage: AdminContentPage<AdminUserAccountRow>,
    ): string | undefined =>
      lastPage.hasMore && lastPage.nextCursor !== null
        ? lastPage.nextCursor
        : undefined,
    staleTime: 30_000,
  });
}

/**
 * Force-downgrade an org to the FREE plan (platform "cancel subscription").
 * On success the org picker (plan column / suspension badges) and the admin
 * audit log are invalidated so the row + trail re-render.
 */
export function useDowngradeOrg(): UseMutationResult<
  ModerationStateResponse,
  Error,
  { id: string; reason: string }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      downgradeAdminOrg(id, reason),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: adminKeys.orgs() });
      void qc.invalidateQueries({ queryKey: adminKeys.auditLog() });
    },
  });
}

/**
 * Set, extend, or clear an org's FREE-period expiry (`null` = reset to the
 * lazy default). On success the org's drill-down header, the org picker,
 * and the admin audit log are invalidated so the new expiry + trail entry
 * re-render.
 */
export function useSetOrgFreePeriod(): UseMutationResult<
  AdminOrgSummary,
  Error,
  { id: string; freeExpiresAt: string | null; reason?: string }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      freeExpiresAt,
      reason,
    }: {
      id: string;
      freeExpiresAt: string | null;
      reason?: string;
    }) => setAdminOrgFreePeriod(id, freeExpiresAt, reason),
    onSuccess: (_data, variables) => {
      void qc.invalidateQueries({ queryKey: adminKeys.orgSummary(variables.id) });
      void qc.invalidateQueries({ queryKey: adminKeys.orgs() });
      void qc.invalidateQueries({ queryKey: adminKeys.auditLog() });
    },
  });
}

// ============================================================
// Workstream E — screen inspector (read-only)
// ============================================================

/**
 * The server-resolved now-playing stack + moderation state for one
 * screen. Only fetched while the inspector panel is open (`enabled`).
 */
export function useAdminScreenCurrentContent(
  screenId: string,
  enabled: boolean,
): UseQueryResult<AdminScreenCurrentContent, Error> {
  return useQuery({
    queryKey: adminKeys.screenContent(screenId),
    queryFn: () => getAdminScreenCurrentContent(screenId),
    enabled,
    staleTime: 10_000,
  });
}

/**
 * One window of proof-of-play events for the inspector panel. The
 * from/to window is part of the key so adjusting the range re-fetches.
 */
export function useAdminScreenProofOfPlay(
  screenId: string,
  params: AdminProofOfPlayParams,
  enabled: boolean,
): UseQueryResult<AdminProofOfPlayPage, Error> {
  return useQuery({
    queryKey: adminKeys.screenProofOfPlay(screenId, params),
    queryFn: () => getAdminScreenProofOfPlay(screenId, params),
    enabled,
    staleTime: 10_000,
  });
}

// ============================================================
// Admin-account management (platform staff directory)
// ============================================================

/** All platform-admin accounts (the staff directory). */
export function useAdminAccounts(): UseQueryResult<AdminAccountSummary[], Error> {
  return useQuery({
    queryKey: adminKeys.adminAccounts(),
    queryFn: () => listAdminAccounts(),
    staleTime: 30_000,
  });
}

/** Create a new platform-admin account; invalidates the directory on success. */
export function useCreateAdminAccount(): UseMutationResult<
  AdminAccountSummary,
  Error,
  CreateAdminAccountPayload
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateAdminAccountPayload) => createAdminAccount(payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: adminKeys.adminAccounts() });
    },
  });
}

/** Variables for {@link useSetAdminAccountActive}. */
export interface SetAdminAccountActiveVars {
  id: string;
  /** `true` enables the account, `false` disables sign-in. */
  active: boolean;
}

/**
 * Enable or disable a platform-admin account. On success the staff
 * directory is invalidated so the row's active badge re-renders.
 */
export function useSetAdminAccountActive(): UseMutationResult<
  AdminAccountSummary,
  Error,
  SetAdminAccountActiveVars
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, active }: SetAdminAccountActiveVars) =>
      active ? enableAdminAccount(id) : disableAdminAccount(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: adminKeys.adminAccounts() });
    },
  });
}

// ============================================================
// Per-account drill-down + read-only single-item viewers
// ============================================================

/**
 * One org's drill-down header: the org summary card + per-content-type
 * counts. Platform-wide cluster, so the key omits `activeOrgId`. Only
 * fetched while `id` is non-empty.
 */
export function useAdminOrgSummary(
  id: string,
): UseQueryResult<AdminOrgSummaryWithCounts, Error> {
  return useQuery({
    queryKey: adminKeys.orgSummary(id),
    queryFn: () => getAdminOrgSummary(id),
    enabled: id.length > 0,
    staleTime: 30_000,
  });
}

/**
 * A read-only single-item detail fetch for one of the seven content
 * viewers. Each is gated on `enabled` (the viewer is open) so a closed
 * dialog never fetches. The full content (canvasData / resolved tree /
 * signed URLs) comes straight from the admin api — no tenant client.
 */
export function useAdminDesignDetail(
  id: string,
  enabled: boolean,
): UseQueryResult<AdminDesignDetail, Error> {
  return useQuery({
    queryKey: adminKeys.detail('design', id),
    queryFn: () => getAdminDesignDetail(id),
    enabled: enabled && id.length > 0,
    staleTime: 30_000,
  });
}

export function useAdminCompositionDetail(
  id: string,
  enabled: boolean,
): UseQueryResult<AdminCompositionDetail, Error> {
  return useQuery({
    queryKey: adminKeys.detail('composition', id),
    queryFn: () => getAdminCompositionDetail(id),
    enabled: enabled && id.length > 0,
    staleTime: 30_000,
  });
}

export function useAdminVideoWallDetail(
  id: string,
  enabled: boolean,
): UseQueryResult<AdminVideoWallDetail, Error> {
  return useQuery({
    queryKey: adminKeys.detail('video-wall', id),
    queryFn: () => getAdminVideoWallDetail(id),
    enabled: enabled && id.length > 0,
    staleTime: 30_000,
  });
}

export function useAdminPlaylistDetail(
  id: string,
  enabled: boolean,
): UseQueryResult<AdminPlaylistDetail, Error> {
  return useQuery({
    queryKey: adminKeys.detail('playlist', id),
    queryFn: () => getAdminPlaylistDetail(id),
    enabled: enabled && id.length > 0,
    staleTime: 30_000,
  });
}

export function useAdminScreenDetail(
  id: string,
  enabled: boolean,
): UseQueryResult<AdminScreenDetail, Error> {
  return useQuery({
    queryKey: adminKeys.detail('screen', id),
    queryFn: () => getAdminScreenDetail(id),
    enabled: enabled && id.length > 0,
    staleTime: 30_000,
  });
}

// ============================================================
// Admin SCREEN editing (cross-org, audited) — Increment 3a
// ============================================================
//
// Screens are FORM-based, so there is no adapter (unlike the designer). These
// mutations call the admin-scoped screen endpoints; on success they write the
// refreshed detail straight into the `detail('screen', id)` cache so the form
// re-renders without a flicker, and invalidate the screens listing (status /
// content columns) + the platform audit log (every write is audited).

/**
 * Shared `onSuccess` for the four screen-edit mutations: prime the screen
 * detail cache with the fresh row, then invalidate the cross-org screens
 * listings + the audit log.
 */
function useScreenEditOnSuccess(): (detail: AdminScreenDetail) => void {
  const qc = useQueryClient();
  return (detail: AdminScreenDetail) => {
    qc.setQueryData(adminKeys.detail('screen', detail.id), detail);
    void qc.invalidateQueries({ queryKey: adminKeys.content('screens') });
    void qc.invalidateQueries({ queryKey: adminKeys.auditLog() });
  };
}

/** Variables for {@link useUpdateAdminScreen}. */
export interface UpdateAdminScreenVars {
  id: string;
  payload: AdminUpdateScreenPayload;
}

/** Update a screen's settings as platform admin (cross-org, audited). */
export function useUpdateAdminScreen(): UseMutationResult<
  AdminScreenDetail,
  Error,
  UpdateAdminScreenVars
> {
  const onSuccess = useScreenEditOnSuccess();
  return useMutation({
    mutationFn: ({ id, payload }: UpdateAdminScreenVars) =>
      updateAdminScreen(id, payload),
    onSuccess,
  });
}

/** Variables for {@link useAssignAdminScreenGroup}. */
export interface AssignAdminScreenGroupVars {
  id: string;
  groupId: string | null;
}

/** Assign or clear a screen's group as platform admin (cross-org, audited). */
export function useAssignAdminScreenGroup(): UseMutationResult<
  AdminScreenDetail,
  Error,
  AssignAdminScreenGroupVars
> {
  const onSuccess = useScreenEditOnSuccess();
  return useMutation({
    mutationFn: ({ id, groupId }: AssignAdminScreenGroupVars) =>
      assignAdminScreenGroup(id, { groupId }),
    onSuccess,
  });
}

/** Variables for {@link useAssignAdminScreenPlaylist}. */
export interface AssignAdminScreenPlaylistVars {
  id: string;
  playlistId: string | null;
}

/** Assign or clear a screen's now-playing playlist as platform admin. */
export function useAssignAdminScreenPlaylist(): UseMutationResult<
  AdminScreenDetail,
  Error,
  AssignAdminScreenPlaylistVars
> {
  const onSuccess = useScreenEditOnSuccess();
  return useMutation({
    mutationFn: ({ id, playlistId }: AssignAdminScreenPlaylistVars) =>
      assignAdminScreenPlaylist(id, { playlistId }),
    onSuccess,
  });
}

/** Variables for {@link useSetAdminScreenEmergencyOverride}. */
export interface SetAdminScreenEmergencyOverrideVars {
  id: string;
  url: string | null;
}

/** Set or clear a screen's emergency takeover URL as platform admin. */
export function useSetAdminScreenEmergencyOverride(): UseMutationResult<
  AdminScreenDetail,
  Error,
  SetAdminScreenEmergencyOverrideVars
> {
  const onSuccess = useScreenEditOnSuccess();
  return useMutation({
    mutationFn: ({ id, url }: SetAdminScreenEmergencyOverrideVars) =>
      setAdminScreenEmergencyOverride(id, { url }),
    onSuccess,
  });
}

// ============================================================
// Admin PLAYLIST editing (cross-org, audited) — Increment 3b
// ============================================================
//
// Playlists are FORM-based (no canvas, no version control), so — like screens
// — there is no adapter. These mutations call the admin-scoped playlist
// endpoints; on success they write the refreshed detail straight into the
// `detail('playlist', id)` cache so the viewer re-renders without a flicker,
// and invalidate the playlists listing (item-count / duration columns) + the
// platform audit log (every write is audited).

/**
 * Shared `onSuccess` for the five playlist-edit mutations: prime the playlist
 * detail cache with the fresh row, then invalidate the cross-org playlists
 * listings + the audit log.
 */
function usePlaylistEditOnSuccess(): (detail: AdminPlaylistDetail) => void {
  const qc = useQueryClient();
  return (detail: AdminPlaylistDetail) => {
    qc.setQueryData(adminKeys.detail('playlist', detail.id), detail);
    void qc.invalidateQueries({ queryKey: adminKeys.content('playlists') });
    void qc.invalidateQueries({ queryKey: adminKeys.auditLog() });
  };
}

/** Variables for {@link useUpdateAdminPlaylist}. */
export interface UpdateAdminPlaylistVars {
  id: string;
  payload: AdminUpdatePlaylistPayload;
}

/** Update a playlist's metadata as platform admin (cross-org, audited). */
export function useUpdateAdminPlaylist(): UseMutationResult<
  AdminPlaylistDetail,
  Error,
  UpdateAdminPlaylistVars
> {
  const onSuccess = usePlaylistEditOnSuccess();
  return useMutation({
    mutationFn: ({ id, payload }: UpdateAdminPlaylistVars) =>
      updateAdminPlaylist(id, payload),
    onSuccess,
  });
}

/** Variables for {@link useAddAdminPlaylistItem}. */
export interface AddAdminPlaylistItemVars {
  id: string;
  payload: AdminAddPlaylistItemPayload;
}

/** Append an item to a playlist as platform admin (cross-org, audited). */
export function useAddAdminPlaylistItem(): UseMutationResult<
  AdminPlaylistDetail,
  Error,
  AddAdminPlaylistItemVars
> {
  const onSuccess = usePlaylistEditOnSuccess();
  return useMutation({
    mutationFn: ({ id, payload }: AddAdminPlaylistItemVars) =>
      addAdminPlaylistItem(id, payload),
    onSuccess,
  });
}

/** Variables for {@link useUpdateAdminPlaylistItem}. */
export interface UpdateAdminPlaylistItemVars {
  id: string;
  itemId: string;
  payload: AdminUpdatePlaylistItemPayload;
}

/** Update a playlist item's per-item settings as platform admin (audited). */
export function useUpdateAdminPlaylistItem(): UseMutationResult<
  AdminPlaylistDetail,
  Error,
  UpdateAdminPlaylistItemVars
> {
  const onSuccess = usePlaylistEditOnSuccess();
  return useMutation({
    mutationFn: ({ id, itemId, payload }: UpdateAdminPlaylistItemVars) =>
      updateAdminPlaylistItem(id, itemId, payload),
    onSuccess,
  });
}

/** Variables for {@link useRemoveAdminPlaylistItem}. */
export interface RemoveAdminPlaylistItemVars {
  id: string;
  itemId: string;
}

/** Remove an item from a playlist as platform admin (cross-org, audited). */
export function useRemoveAdminPlaylistItem(): UseMutationResult<
  AdminPlaylistDetail,
  Error,
  RemoveAdminPlaylistItemVars
> {
  const onSuccess = usePlaylistEditOnSuccess();
  return useMutation({
    mutationFn: ({ id, itemId }: RemoveAdminPlaylistItemVars) =>
      removeAdminPlaylistItem(id, itemId),
    onSuccess,
  });
}

/** Variables for {@link useReorderAdminPlaylistItems}. */
export interface ReorderAdminPlaylistItemsVars {
  id: string;
  itemIds: string[];
}

/** Reorder a playlist's items (full id list) as platform admin (audited). */
export function useReorderAdminPlaylistItems(): UseMutationResult<
  AdminPlaylistDetail,
  Error,
  ReorderAdminPlaylistItemsVars
> {
  const onSuccess = usePlaylistEditOnSuccess();
  return useMutation({
    mutationFn: ({ id, itemIds }: ReorderAdminPlaylistItemsVars) =>
      reorderAdminPlaylistItems(id, itemIds),
    onSuccess,
  });
}

export function useAdminMediaDetail(
  id: string,
  enabled: boolean,
): UseQueryResult<AdminMediaDetail, Error> {
  return useQuery({
    queryKey: adminKeys.detail('media', id),
    queryFn: () => getAdminMediaDetail(id),
    enabled: enabled && id.length > 0,
    staleTime: 30_000,
  });
}

export function useAdminRecordingDetail(
  id: string,
  enabled: boolean,
): UseQueryResult<AdminRecordingDetail, Error> {
  return useQuery({
    queryKey: adminKeys.detail('recording', id),
    queryFn: () => getAdminRecordingDetail(id),
    enabled: enabled && id.length > 0,
    staleTime: 30_000,
  });
}

// ============================================================
// Admin designer — media picker source (cross-org, signed)
// ============================================================

/** One page of media assets for the admin picker (matches the tenant shape). */
interface AdminOrgMediaQueryPage {
  data: MediaAsset[];
  meta: { nextCursor: string | null; hasMore: boolean; pageSize: number };
}

/**
 * Cursor-paginated, signed media listing for the admin designer's media
 * picker, scoped to one TARGET org. Mirrors the tenant `useMediaList` page
 * shape (`{ data, meta.nextCursor }`) so the picker can flatten both the same
 * way. Only enabled while the picker has a non-empty admin org id; the tenant
 * designer never enables it. Re-uses the `MediaAssetStatus` processing-poll
 * cadence the tenant picker relies on (a fresh upload there is N/A in admin
 * mode, but a slow refetch keeps a stale signed URL from lingering).
 */
export function useAdminOrgMediaList(
  orgId: string | null,
  filters: { mediaType?: MediaType; search?: string },
): UseInfiniteQueryResult<
  { pages: AdminOrgMediaQueryPage[]; pageParams: Array<string | undefined> },
  Error
> {
  return useInfiniteQuery({
    queryKey: adminKeys.orgMediaAssets(
      orgId ?? '',
      filters.mediaType ?? 'all',
      filters.search ?? '',
    ),
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      listAdminOrgMediaAssets(orgId ?? '', {
        pageSize: 48,
        ...(filters.mediaType ? { mediaType: filters.mediaType } : {}),
        ...(filters.search ? { q: filters.search } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage: AdminOrgMediaQueryPage): string | undefined =>
      lastPage.meta.hasMore && lastPage.meta.nextCursor !== null
        ? lastPage.meta.nextCursor
        : undefined,
    enabled: orgId !== null && orgId.length > 0,
    staleTime: 30_000,
  });
}

// ============================================================
// Global fonts (ADR 185, hardened by ADR 186) — SUPER_ADMIN promotes an org's
// font to global; the promotion copies it into the reserved platform org, so
// re-running promote on a legacy in-place row is the "Secure" heal action.
// ============================================================

/** List every current global (platform-promoted) font. */
export function useGlobalFonts(): UseQueryResult<AdminGlobalFontRow[], Error> {
  return useQuery({
    queryKey: adminKeys.globalFonts(),
    queryFn: listGlobalFonts,
    staleTime: 30_000,
  });
}

/** Promote an org-uploaded FONT asset to global (by media-asset id). */
export function usePromoteFont(): UseMutationResult<
  AdminGlobalFontRow,
  Error,
  string
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (assetId: string) => promoteFontToGlobal(assetId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: adminKeys.globalFonts() });
      void qc.invalidateQueries({ queryKey: adminKeys.auditLog() });
    },
  });
}

/** Demote a global font back to its source org (by media-asset id). */
export function useDemoteFont(): UseMutationResult<
  AdminGlobalFontRow[],
  Error,
  string
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => demoteGlobalFont(id),
    onSuccess: (list) => {
      // The endpoint returns the refreshed list — seed it so the table updates
      // instantly, and still invalidate so a background refetch reconciles.
      qc.setQueryData(adminKeys.globalFonts(), list);
      void qc.invalidateQueries({ queryKey: adminKeys.globalFonts() });
      void qc.invalidateQueries({ queryKey: adminKeys.auditLog() });
    },
  });
}
