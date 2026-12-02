'use client';

import type { ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { Alert } from '@/components/shared/alert';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { SkeletonBox, SkeletonText } from '@/components/shared/skeletons';
import type { AdminUserSummary } from '@/lib/admin-api';
import { cn } from '@/lib/utils';

/**
 * Small presentational helpers shared by the read-only admin content viewers
 * (design / composition / video-wall / playlist / media / recording) and by
 * the sibling `ScreenInspectorPanel`.
 *
 * English-only — the platform console is not localized. That is the posture
 * for the whole of `components/admin/`: it is a staff surface, and the app's
 * locale comes from the operator's own dashboard cookie, so a partially
 * translated console renders mixed-locale rather than translated.
 */

/** A labelled definition-list cell. */
export function Field({
  label,
  value,
  mono,
  className,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  className?: string;
}): JSX.Element {
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5', className)}>
      <dt className="text-xs uppercase tracking-wide text-text-tertiary">
        {label}
      </dt>
      <dd
        className={cn(
          'truncate text-sm text-text-primary',
          mono && 'font-mono text-xs',
        )}
      >
        {value}
      </dd>
    </div>
  );
}

/** Org + owner context row every detail payload carries. */
export function ViewerContext({
  organizationId,
  organizationName,
  owner,
}: {
  organizationId: string;
  organizationName: string;
  owner: AdminUserSummary | null;
}): JSX.Element {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
      <Field
        label="Organization"
        value={<span title={organizationId}>{organizationName}</span>}
      />
      <Field
        label="Owner"
        value={
          owner ? (
            <span title={`${owner.firstName} ${owner.lastName}`}>
              {owner.email}
            </span>
          ) : (
            <span className="text-text-tertiary">—</span>
          )
        }
      />
    </dl>
  );
}

/** One label/value pair's worth of skeleton, matching {@link Field}. */
function SkeletonField(): JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <SkeletonText className="h-2 w-16" />
      <SkeletonText className="w-24" />
    </div>
  );
}

/**
 * Skeleton body for a viewer that is loading its detail payload.
 *
 * A spinner only says "something is happening"; a skeleton says WHAT is about
 * to appear and reserves its box, so the dialog does not jump when the payload
 * lands (`components/shared/skeletons.tsx` — "sizes match the real component
 * they stand in for"). The shape mirrors what the viewers actually render: an
 * optional 16:9 preview frame, the two-column org/owner {@link ViewerContext},
 * and a definition list of fields. Bodies that open straight into data
 * (playlist, the screen inspector) pass `preview={false}`.
 */
export function ViewerLoading({
  preview = true,
  fieldCount = 3,
  testId = 'admin-viewer-loading',
}: {
  preview?: boolean;
  fieldCount?: number;
  testId?: string;
} = {}): JSX.Element {
  return (
    <div className="flex flex-col gap-4" data-testid={testId} aria-busy="true">
      <span className="sr-only">Loading…</span>
      {preview && <SkeletonBox className="aspect-video w-full" />}
      <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
        <SkeletonField />
        <SkeletonField />
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        {Array.from({ length: fieldCount }).map((_, i) => (
          <SkeletonField key={i} />
        ))}
      </div>
    </div>
  );
}

/**
 * Skeleton for a loading admin table body (proof-of-play, playlist items) —
 * the row-shaped counterpart to {@link ViewerLoading}, so the table area does
 * not collapse to a one-line spinner and then jump to N rows.
 */
export function ViewerTableSkeleton({
  rows = 4,
  testId,
}: {
  rows?: number;
  testId?: string;
} = {}): JSX.Element {
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border p-3"
      data-testid={testId}
      aria-busy="true"
    >
      <span className="sr-only">Loading…</span>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3">
          <SkeletonText className="w-32 shrink-0" />
          <SkeletonText className="w-full" />
          <SkeletonText className="w-12 shrink-0" />
        </div>
      ))}
    </div>
  );
}

/**
 * Recovery surface for a viewer (or inspector section) whose fetch failed.
 *
 * A failed admin fetch used to render as a bare `<p>` — no icon, no
 * `role="alert"`, no way out but closing the dialog. It now composes the
 * shared {@link Alert} (which supplies the icon + `role="alert"`) with the
 * shared {@link Button}, and takes the query's `refetch` so the staff member
 * can retry in place. The server's actual message is kept: on a platform
 * console a 403/404/timeout is the diagnostic, not noise.
 */
export function ViewerError({
  message,
  onRetry,
  testId = 'admin-viewer-error',
}: {
  message: string;
  /** Usually the TanStack Query `refetch` for the failed query. */
  onRetry?: () => void;
  testId?: string;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      <Alert variant="error" title="Could not load this item">
        {message}
      </Alert>
      {onRetry !== undefined && (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onRetry}
            data-testid={`${testId}-retry`}
          >
            <RotateCcw className="h-4 w-4" aria-hidden />
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}

/** A "Disabled" / status pill, reused across viewers. */
export function StatusTag({
  tone,
  children,
  title,
}: {
  tone: BadgeTone;
  children: ReactNode;
  title?: string;
}): JSX.Element {
  return (
    <Badge tone={tone} size="xs" title={title}>
      {children}
    </Badge>
  );
}

/** Human-readable bytes. */
export function formatBytes(n: number | null): string {
  if (n === null || !Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** Human-readable seconds → `Mm SSs`. */
export function formatSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '—';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m === 0) return `${s}s`;
  return `${m}m ${s.toString().padStart(2, '0')}s`;
}
