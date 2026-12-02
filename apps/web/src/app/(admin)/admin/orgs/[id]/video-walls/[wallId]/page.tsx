'use client';

import { useMemo } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, ShieldAlert } from 'lucide-react';
import { VideoWallEditor } from '@/components/video-walls/editor/VideoWallEditor';
import { uuidRegex } from '@/components/designer/designer-utils';
import { createAdminVideoWallAdapter } from '@/lib/admin-editor-adapters';
import { useAdminVideoWallDetail, useAdminOrgSummary } from '@/hooks/useAdmin';

/**
 * Platform-admin VIDEO WALL editor wrapper.
 *
 * Opens ANY org's video wall in the REAL video-wall editor (the same
 * `VideoWallEditor` the tenant uses) but routes the load (wall + its tiles +
 * the org's playlists), the wholesale save, AND the per-tile lifecycle through
 * the admin-scoped endpoints — admin token, NO `X-Org-Id`. There is no
 * impersonation: the admin identity is platform-wide, and the server reuses
 * the tenant video-walls/tiles services with a SUPER_ADMIN ownership bypass so
 * the wall-room tile fan-out still fires on save.
 *
 * Unlike the designer / composition wrappers there is no separate media-source
 * context: the video-wall editor resolves ALL its referenced content (tiles +
 * playlists) through the adapter's `tiles` / `listPlaylists`, so the single
 * `adapter` prop is the only seam. The editor itself suppresses only the
 * tenant-only pairing affordance (no admin pair-code route) when it is set.
 *
 * Rendered as a fixed full-viewport surface so the editor escapes the admin
 * console's constrained content column and gets full real estate.
 */
export default function AdminVideoWallEditorPage(): JSX.Element {
  // The org id comes from the SHARED `[id]` slug (the per-account drill-down
  // route is `orgs/[id]`); Next.js forbids a sibling `[orgId]` at the same path
  // depth, so this nested editor reuses `[id]` and aliases it to `orgId` below.
  const params = useParams<{ id: string; wallId: string }>();
  const orgId = params?.id ?? '';
  const wallId = params?.wallId ?? '';

  // Lightweight context for the banner labels (name + org). The viewer detail
  // query is cache-shared with the read-only viewer, so this is usually warm.
  const detail = useAdminVideoWallDetail(wallId, wallId.length > 0);
  const summary = useAdminOrgSummary(orgId);

  const wallName = detail.data?.name ?? 'Video wall';
  const orgName = summary.data?.org.name ?? detail.data?.organizationName ?? 'account';

  // The adapter's screen / playlist listings MUST be scoped to the wall's TRUE
  // owning org (the server source of truth), NOT the client-controlled `[id]`
  // URL slug — otherwise a mismatched slug could surface another org's content
  // for a zone pick (mirrors the designs / composition fix). The slug is only a
  // routing convenience; the save resolves the org from the wall id server-side.
  const contentOrgId = detail.data?.organizationId ?? orgId;

  // Adapter instance keyed on the resolved org so its screen/playlist source is
  // bound to the right tenant. In the normal (slug == true org) case this never
  // changes, so the editor's load effect does not re-fire.
  const adapter = useMemo(
    () => createAdminVideoWallAdapter(contentOrgId),
    [contentOrgId],
  );

  const validIds = uuidRegex.test(orgId) && uuidRegex.test(wallId);

  if (!validIds) {
    return (
      <div className="flex flex-col gap-4" data-testid="admin-video-wall-editor-invalid">
        <Link
          href="/admin"
          className="inline-flex items-center gap-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          Back to console
        </Link>
        <p className="text-sm text-status-error">
          Invalid video wall or organization id.
        </p>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-30 flex flex-col bg-bg-primary"
      data-testid="admin-video-wall-editor"
    >
      <div className="flex flex-shrink-0 items-center gap-3 border-b border-border bg-bg-secondary px-4 py-2">
        <Link
          href={`/admin/orgs/${orgId}`}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
          data-testid="admin-video-wall-editor-back"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">Back to {orgName}</span>
          <span className="sm:hidden">Back</span>
        </Link>
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert
            className="h-4 w-4 flex-shrink-0 text-status-warning"
            aria-hidden
          />
          <p className="truncate text-sm text-text-primary">
            Editing <span className="font-medium">{wallName}</span>
            <span className="text-text-tertiary"> · {orgName}</span>
          </p>
        </div>
        <span className="ml-auto flex-shrink-0 rounded-full border border-border bg-bg-tertiary px-2 py-0.5 text-2xs font-medium uppercase tracking-wider text-text-secondary">
          Platform admin
        </span>
      </div>
      <div className="relative min-h-0 flex-1">
        <VideoWallEditor id={wallId} adapter={adapter} />
      </div>
    </div>
  );
}
