'use client';

import { useMemo } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, ShieldAlert } from 'lucide-react';
import { DesignerShell } from '@/components/designer/DesignerShell';
import { uuidRegex } from '@/components/designer/designer-utils';
import { createAdminDesignerAdapter } from '@/lib/admin-editor-adapters';
import { useAdminDesignDetail, useAdminOrgSummary } from '@/hooks/useAdmin';

/**
 * Platform-admin DESIGN editor wrapper.
 *
 * Opens ANY org's design in the REAL designer (the same `DesignerShell` the
 * tenant uses) but routes every load / save / media-pick through the
 * admin-scoped endpoints — admin token, NO `X-Org-Id`. There is no
 * impersonation: the admin identity is platform-wide, and the server reuses
 * the tenant designs.service with a SUPER_ADMIN ownership bypass so versioning
 * + live-binding still fire on save.
 *
 * The adapter (`createAdminDesignerAdapter`) and the `adminMediaOrgId` are the
 * only two things that differ from the tenant designer page; everything below
 * the shell is identical, which is the whole point of the additive seam.
 *
 * Rendered as a fixed full-viewport surface so the editor escapes the admin
 * console's constrained `max-w-7xl` content column and gets full real estate.
 */
export default function AdminDesignEditorPage(): JSX.Element {
  // The org id comes from the SHARED `[id]` slug (the per-account drill-down
  // route is `orgs/[id]`); Next.js forbids a sibling `[orgId]` at the same path
  // depth, so this nested editor reuses `[id]` and aliases it to `orgId` below.
  const params = useParams<{ id: string; designId: string }>();
  const orgId = params?.id ?? '';
  const designId = params?.designId ?? '';

  // One stable adapter instance for the editor's lifetime (its identity feeds
  // the loader / autosave effect deps).
  const adapter = useMemo(() => createAdminDesignerAdapter(), []);

  // Lightweight context for the banner labels (name + org). The viewer detail
  // query is cache-shared with the read-only viewer, so this is usually warm.
  const detail = useAdminDesignDetail(designId, designId.length > 0);
  const summary = useAdminOrgSummary(orgId);

  const designName = detail.data?.name ?? 'Design';
  const orgName = summary.data?.org.name ?? detail.data?.organizationName ?? 'account';

  // The media picker MUST be scoped to the design's TRUE owning org (the server
  // source of truth), NOT the client-controlled `[id]` URL slug — otherwise a
  // mismatched slug could surface another org's media for a cross-org pick. The
  // slug is only a routing convenience; the save resolves the org from the
  // design id server-side, so we bind the picker to the same authority here.
  const mediaOrgId = detail.data?.organizationId ?? orgId;

  const validIds =
    uuidRegex.test(orgId) && uuidRegex.test(designId);

  if (!validIds) {
    return (
      <div className="flex flex-col gap-4" data-testid="admin-design-editor-invalid">
        <Link
          href="/admin"
          className="inline-flex items-center gap-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          Back to console
        </Link>
        <p className="text-sm text-status-error">Invalid design or organization id.</p>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-30 flex flex-col bg-bg-primary"
      data-testid="admin-design-editor"
    >
      <div className="flex flex-shrink-0 items-center gap-3 border-b border-border bg-bg-secondary px-4 py-2">
        <Link
          href={`/admin/orgs/${orgId}`}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
          data-testid="admin-design-editor-back"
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
            Editing <span className="font-medium">{designName}</span>
            <span className="text-text-tertiary"> · {orgName}</span>
          </p>
        </div>
        <span className="ml-auto flex-shrink-0 rounded-full border border-border bg-bg-tertiary px-2 py-0.5 text-2xs font-medium uppercase tracking-wider text-text-secondary">
          Platform admin
        </span>
      </div>
      <div className="relative min-h-0 flex-1">
        <DesignerShell
          designId={designId}
          adapter={adapter}
          adminMediaOrgId={mediaOrgId}
        />
      </div>
    </div>
  );
}
