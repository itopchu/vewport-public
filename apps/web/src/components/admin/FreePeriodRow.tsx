'use client';

import { useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { notify } from '@/lib/notify';
import type { AdminOrgSummary } from '@/lib/admin-api';
import { formatErrorMessage } from '@/lib/utils';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';

/** Add N calendar months without letting the host timezone alter the instant. */
function addMonths(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

function formatInstant(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(d);
}

export interface FreePeriodRowProps {
  /** The drill-down header's org summary (free-period fields included). */
  org: Pick<
    AdminOrgSummary,
    'id' | 'name' | 'plan' | 'freeExpiresAt' | 'freeExpiresAtSource'
  >;
  /**
   * Performs the actual `PATCH /admin/orgs/:id/free-period` call (an ISO
   * instant, or null to reset to the lazy default). The row toasts
   * success/error itself.
   */
  onSetFreePeriod: (freeExpiresAt: string | null) => Promise<void>;
}

/**
 * "Free period" row for the admin org drill-down header — shows the
 * RESOLVED FREE-period expiry (stored or lazy default) and lets platform
 * staff extend it (+1 / +3 months), set an explicit date, or clear the
 * override, without raw prod SQL. Only rendered for orgs on the FREE plan
 * (the value has no effect anywhere else).
 *
 * English-only staff surface — same convention as the org-downgrade
 * dialog copy (no 10-locale catalog churn for platform-governance tools).
 * Quick-extend is anchored to the LATER of now / the current expiry, so
 * "+1 month" reads as "one more month" for an active org and "one month
 * from today" for an already-expired one.
 */
export function FreePeriodRow({
  org,
  onSetFreePeriod,
}: FreePeriodRowProps): JSX.Element | null {
  const [dateValue, setDateValue] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);

  if (org.plan.toLowerCase() !== 'free') return null;

  const resolved = org.freeExpiresAt ? new Date(org.freeExpiresAt) : null;
  const expired = resolved !== null && resolved.getTime() <= Date.now();

  async function submit(next: string | null): Promise<void> {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onSetFreePeriod(next);
      notify.success(
        next === null
          ? `Reset ${org.name}'s free period to the default`
          : `Set ${org.name}'s free period to end ${formatInstant(next)}`,
      );
      setDateValue('');
    } catch (error: unknown) {
      notify.error(formatErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  function extendByMonths(months: number): void {
    // Anchor on the later of now / the current expiry (see the JSDoc above).
    const base =
      resolved !== null && resolved.getTime() > Date.now()
        ? resolved
        : new Date();
    void submit(addMonths(base, months).toISOString());
  }

  function applyDate(): void {
    if (dateValue === '') return;
    // The picker yields a day — stamp midnight UTC of that day. Past dates
    // are allowed (deliberate lock); the API logs them loudly.
    void submit(new Date(dateValue + 'T00:00:00.000Z').toISOString());
  }

  return (
    <div
      className="flex flex-col gap-3 rounded-md border border-border bg-bg-tertiary p-4"
      data-testid="admin-free-period-row"
    >
      <div className="flex flex-wrap items-center gap-2">
        <CalendarClock className="h-4 w-4 text-text-tertiary" aria-hidden />
        <span className="text-xs uppercase tracking-wide text-text-tertiary">
          Free period
        </span>
        <span
          className="text-sm font-medium text-text-primary"
          data-testid="admin-free-period-value"
        >
          {resolved ? `ends ${formatInstant(resolved.toISOString())}` : '—'}
        </span>
        {org.freeExpiresAtSource === 'derived' ? (
          <span
            className="text-xs text-text-tertiary"
            data-testid="admin-free-period-derived"
          >
            (default: created + 1 month)
          </span>
        ) : null}
        {expired ? (
          <Badge tone="error" size="xs" data-testid="admin-free-period-expired">
            Expired — playback locked
          </Badge>
        ) : (
          <Badge tone="success" size="xs">Active</Badge>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => extendByMonths(1)}
          disabled={submitting}
          data-testid="admin-free-period-plus1"
          title="Extend the free period by one month (from now if already expired)"
        >
          +1 month
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => extendByMonths(3)}
          disabled={submitting}
          data-testid="admin-free-period-plus3"
          title="Extend the free period by three months (from now if already expired)"
        >
          +3 months
        </Button>
        <div className="flex items-center gap-2">
          <label htmlFor="admin-free-period-date" className="sr-only">
            Free period end date
          </label>
          <Input
            id="admin-free-period-date"
            type="date"
            value={dateValue}
            onChange={(e) => setDateValue(e.target.value)}
            disabled={submitting}
            className="h-9 w-auto"
            data-testid="admin-free-period-date"
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={applyDate}
            disabled={submitting || dateValue === ''}
            data-testid="admin-free-period-set"
            title="Set the free period to end at midnight UTC on this date (a past date locks playback immediately)"
          >
            Set date
          </Button>
        </div>
        {org.freeExpiresAtSource === 'stored' ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void submit(null)}
            disabled={submitting}
            data-testid="admin-free-period-clear"
            title="Clear the explicit expiry and fall back to the default (created + 1 month)"
          >
            Reset to default
          </Button>
        ) : null}
      </div>
    </div>
  );
}
