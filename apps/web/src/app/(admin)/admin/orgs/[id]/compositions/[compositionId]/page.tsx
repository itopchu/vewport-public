'use client';

import { useMemo } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, ShieldAlert } from 'lucide-react';
import { CompositionEditor } from '@/components/compositions/editor/CompositionEditor';
import { uuidRegex } from '@/components/designer/designer-utils';
import { createAdminCompositionAdapter } from '@/lib/admin-editor-adapters';
import { useAdminCompositionDetail, useAdminOrgSummary } from '@/hooks/useAdmin';

/**
 * Platform-admin COMPOSITION editor wrapper.
 *
 * Opens ANY org's composition in the REAL composition editor (the same
 * `CompositionEditor` the tenant uses) but routes the load + the two-phase save
 * (metadata then placements) through the admin-scoped endpoints — admin token,
 * NO `X-Org-Id`. There is no impersonation: the admin identity is platform-wide,
 * and the server reuses the tenant compositions.service with a SUPER_ADMIN
 * ownership bypass so versioning (409 on conflict) + live-binding still fire on
 * save.
 *
 * The adapter (`createAdminCompositionAdapter`) and the `adminContentOrgId` are
 * the only two things that differ from the tenant composition page; everything
 * below the editor is identical, which is the whole point of the additive seam.
 *
 * Rendered as a fixed full-viewport surface so the editor escapes the admin
 * console's constrained content column and gets full real estate.
 */
export default function AdminCompositionEditorPage(): JSX.Element {
  // The org id comes from the SHARED `[id]` slug (the per-account drill-down
  // route is `orgs/[id]`); Next.js forbids a sibling `[orgId]` at the same path
  // depth, so this nested editor reuses `[id]` and aliases it to `orgId` below.
  const params = useParams<{ id: string; compositionId: string }>();
  const orgId = params?.id ?? '';
  const compositionId = params?.compositionId ?? '';

  // One stable adapter instance for the editor's lifetime (its identity feeds
  // the loader / save effect deps).
  const adapter = useMemo(() => createAdminCompositionAdapter(), []);

  // Lightweight context for the banner labels (name + org). The viewer detail
  // query is cache-shared with the read-only viewer, so this is usually warm.
  const detail = useAdminCompositionDetail(compositionId, compositionId.length > 0);
  const summary = useAdminOrgSummary(orgId);

  const compositionName = detail.data?.name ?? 'Composition';
  const orgName = summary.data?.org.name ?? detail.data?.organizationName ?? 'account';

  // The library panel MUST be scoped to the composition's TRUE owning org (the
  // server source of truth), NOT the client-controlled `[id]` URL slug —
  // otherwise a mismatched slug could surface another org's content for a
  // cross-org pick. The slug is only a routing convenience; the save resolves
  // the org from the composition id server-side, so we bind the library to the
  // same authority here (mirrors the designs fix).
  const contentOrgId = detail.data?.organizationId ?? orgId;

  const validIds = uuidRegex.test(orgId) && uuidRegex.test(compositionId);

  if (!validIds) {
    return (
      <div className="flex flex-col gap-4" data-testid="admin-composition-editor-invalid">
        <Link
          href="/admin"
          className="inline-flex items-center gap-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          Back to console
        </Link>
        <p className="text-sm text-status-error">
          Invalid composition or organization id.
        </p>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-30 flex flex-col bg-bg-primary"
      data-testid="admin-composition-editor"
    >
      <div className="flex flex-shrink-0 items-center gap-3 border-b border-border bg-bg-secondary px-4 py-2">
        <Link
          href={`/admin/orgs/${orgId}`}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
          data-testid="admin-composition-editor-back"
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
            Editing <span className="font-medium">{compositionName}</span>
            <span className="text-text-tertiary"> · {orgName}</span>
          </p>
        </div>
        <span className="ml-auto flex-shrink-0 rounded-full border border-border bg-bg-tertiary px-2 py-0.5 text-2xs font-medium uppercase tracking-wider text-text-secondary">
          Platform admin
        </span>
      </div>
      <div className="relative min-h-0 flex-1">
        <CompositionEditor
          id={compositionId}
          adapter={adapter}
          adminContentOrgId={contentOrgId}
        />
      </div>
    </div>
  );
}
