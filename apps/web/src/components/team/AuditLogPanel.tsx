'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronLeft, ChevronRight, ScrollText } from 'lucide-react';
import {
  AuditAction,
  type AuditLogEntry,
  type PaginationMeta,
} from '@vewport/shared-types';
import { EmptyState } from '@/components/shared/empty-state';
import { listAuditLog } from '@/lib/audit-log-api';
import { useFormatRelativeTime } from '@/components/screens/useFormatRelativeTime';
import { useAuthStore } from '@/stores/authStore';

/** Page size for the audit-log table. */
const PAGE_SIZE = 20;

/**
 * Maps an {@link AuditAction} onto its translation key under
 * `team.auditLog.actions.*`. Kept as an exhaustive record so a new
 * enum member is a compile error here until a label is added.
 */
const ACTION_LABEL_KEY: Record<AuditAction, string> = {
  [AuditAction.MEMBER_INVITED]: 'memberInvited',
  [AuditAction.INVITE_BLOCKED_BY_POLICY]: 'inviteBlockedByPolicy',
  [AuditAction.INVITE_DECLINED]: 'inviteDeclined',
  [AuditAction.JOIN_REQUEST_CREATED]: 'joinRequestCreated',
  [AuditAction.JOIN_REQUEST_APPROVED]: 'joinRequestApproved',
  [AuditAction.JOIN_REQUEST_DENIED]: 'joinRequestDenied',
  [AuditAction.MEMBER_REMOVED]: 'memberRemoved',
  [AuditAction.MEMBER_ROLE_CHANGED]: 'memberRoleChanged',
  [AuditAction.OWNERSHIP_TRANSFERRED]: 'ownershipTransferred',
  [AuditAction.API_KEY_CREATED]: 'apiKeyCreated',
  [AuditAction.API_KEY_REVOKED]: 'apiKeyRevoked',
  [AuditAction.EMERGENCY_OVERRIDE_SET]: 'emergencyOverrideSet',
  [AuditAction.EMERGENCY_OVERRIDE_CLEARED]: 'emergencyOverrideCleared',
  [AuditAction.SCREEN_DEVICE_BOUND]: 'screenDeviceBound',
  [AuditAction.SCREEN_BINDING_CONFIRMED]: 'screenBindingConfirmed',
  [AuditAction.SCREEN_BINDING_REJECTED]: 'screenBindingRejected',
  [AuditAction.SCREEN_RELEASED]: 'screenReleased',
};

/**
 * Resolves the human-readable label for an audit action. Falls back
 * to the raw action string for any value not in the catalog (defensive
 * — the record above makes that unreachable for known enum members).
 */
function useActionLabel(): (action: AuditAction) => string {
  const t = useTranslations('team.auditLog.actions');
  return useCallback(
    (action: AuditAction): string => {
      const key = ACTION_LABEL_KEY[action];
      return key ? t(key) : action;
    },
    [t],
  );
}

interface AuditRowProps {
  entry: AuditLogEntry;
  /** Locale-aware absolute formatter for the timestamp tooltip. */
  formatAbsolute: (iso: string) => string;
}

function DesktopRow({ entry, formatAbsolute }: AuditRowProps): JSX.Element {
  const actionLabel = useActionLabel();
  const formatRelative = useFormatRelativeTime();
  return (
    <div
      data-testid={`audit-log-row-${entry.id}`}
      className="grid grid-cols-[1.5fr_1.5fr_2fr_1fr] items-center gap-4 border-b border-border px-4 py-3 text-sm last:border-b-0 hover:bg-bg-secondary/50"
    >
      <div
        className="truncate font-medium text-text-primary"
        title={entry.actorLabel}
      >
        {entry.actorLabel}
      </div>
      <div className="truncate text-text-secondary">
        {actionLabel(entry.action)}
      </div>
      <div
        className="truncate text-text-secondary"
        title={entry.targetLabel}
      >
        {entry.targetLabel}
      </div>
      <div
        className="text-text-tertiary"
        title={formatAbsolute(entry.createdAt)}
      >
        {formatRelative(entry.createdAt)}
      </div>
    </div>
  );
}

function MobileCard({ entry, formatAbsolute }: AuditRowProps): JSX.Element {
  const t = useTranslations('team.auditLog');
  const actionLabel = useActionLabel();
  const formatRelative = useFormatRelativeTime();
  return (
    <div
      data-testid={`audit-log-row-${entry.id}`}
      className="rounded-lg border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <p className="truncate font-medium text-text-primary">
          {actionLabel(entry.action)}
        </p>
        <span
          className="text-xs text-text-tertiary"
          title={formatAbsolute(entry.createdAt)}
        >
          {formatRelative(entry.createdAt)}
        </span>
      </div>
      <p className="mt-1 truncate text-xs text-text-secondary">
        {t('card.actorLine', { actor: entry.actorLabel })}
      </p>
      <p
        className="mt-0.5 truncate text-xs text-text-tertiary"
        title={entry.targetLabel}
      >
        {t('card.targetLine', { target: entry.targetLabel })}
      </p>
    </div>
  );
}

/**
 * Owner/admin "Activity" panel surfacing the people-action audit log.
 *
 * Self-contained: fetches its own page of entries, owns loading /
 * error / empty states, and a simple prev/next pager. Rendered on the
 * Team page below the Pending Invitations section — see
 * {@link TeamPageClient} for the placement rationale.
 */
export function AuditLogPanel(): JSX.Element {
  const t = useTranslations('team.auditLog');
  const tCols = useTranslations('team.auditLog.columns');
  const locale = useLocale();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);

  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [meta, setMeta] = useState<PaginationMeta | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const dateFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
    [locale],
  );
  const formatAbsolute = useCallback(
    (iso: string): string => {
      const parsed = new Date(iso);
      return Number.isNaN(parsed.getTime()) ? iso : dateFmt.format(parsed);
    },
    [dateFmt],
  );

  // Reset to the first page whenever the active org changes — page
  // state from a different org is meaningless.
  useEffect(() => {
    setPage(1);
  }, [activeOrgId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    listAuditLog({ page, pageSize: PAGE_SIZE })
      .then((result) => {
        if (cancelled) return;
        setEntries(result.data);
        setMeta(result.meta);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return (): void => {
      cancelled = true;
    };
  }, [page, activeOrgId]);

  const totalPages = meta?.totalPages ?? 1;
  const canPrev = page > 1;
  const canNext = page < totalPages;

  return (
    <div data-testid="audit-log-panel">
      {error && (
        <div
          className="mb-4 rounded-md border border-status-error/30 bg-status-error/10 p-3 text-sm text-status-error"
          data-testid="audit-log-error"
        >
          {error}
        </div>
      )}

      {loading ? (
        <p
          className="text-sm text-text-tertiary"
          data-testid="audit-log-loading"
        >
          {t('loading')}
        </p>
      ) : entries.length === 0 ? (
        <EmptyState
          testId="audit-log-empty"
          icon={ScrollText}
          title={t('emptyTitle')}
          description={t('emptyDescription')}
        />
      ) : (
        <>
          {/* Mobile: card stack. */}
          <div
            data-testid="audit-log-cards"
            className="flex flex-col gap-3 sm:hidden"
          >
            {entries.map((entry) => (
              <MobileCard
                key={entry.id}
                entry={entry}
                formatAbsolute={formatAbsolute}
              />
            ))}
          </div>

          {/* Desktop: 4-column grid table. */}
          <div
            data-testid="audit-log-table"
            className="hidden overflow-hidden rounded-lg border border-border sm:block"
          >
            <div className="grid grid-cols-[1.5fr_1.5fr_2fr_1fr] gap-4 border-b border-border bg-bg-secondary/40 px-4 py-2 text-xs uppercase tracking-wide text-text-tertiary">
              <div>{tCols('actor')}</div>
              <div>{tCols('action')}</div>
              <div>{tCols('target')}</div>
              <div>{tCols('when')}</div>
            </div>
            {entries.map((entry) => (
              <DesktopRow
                key={entry.id}
                entry={entry}
                formatAbsolute={formatAbsolute}
              />
            ))}
          </div>

          {/* Pager — only shown when there is more than one page. */}
          {totalPages > 1 && (
            <div
              className="mt-4 flex items-center justify-between gap-3"
              data-testid="audit-log-pager"
            >
              <p className="text-xs text-text-tertiary">
                {t('pageOf', { page, totalPages })}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={!canPrev}
                  data-testid="audit-log-prev"
                  className="inline-flex h-9 items-center gap-1 rounded-md border border-border px-3 text-sm text-text-secondary transition-colors hover:border-border-focus hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                  {t('previous')}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setPage((p) => Math.min(totalPages, p + 1))
                  }
                  disabled={!canNext}
                  data-testid="audit-log-next"
                  className="inline-flex h-9 items-center gap-1 rounded-md border border-border px-3 text-sm text-text-secondary transition-colors hover:border-border-focus hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('next')}
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
