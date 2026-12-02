'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import { Loader2, RefreshCw } from 'lucide-react';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/shared/card';
import { CheckboxField } from '@/components/shared/checkbox';
import { QueryError } from '@/components/shared/query-error';
import { useRestoreReview } from '@/hooks/usePublicationReview';
import { ApiError } from '@/lib/api-client';
import { useAuthStore } from '@/stores/authStore';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default function AgentRestoreReviewPage(): JSX.Element {
  const params = useParams<{ id: string }>();
  const planId = typeof params.id === 'string' && uuid.test(params.id) ? params.id.toLowerCase() : '';
  const t = useTranslations('agentRestore');
  const common = useTranslations('agentPublication');
  const format = useFormatter();
  const now = useNow({ updateInterval: 1000 });
  const orgId = useAuthStore(state => state.activeOrgId);
  const userId = useAuthStore(state => state.user?.id);
  const { reviewQuery, decisionQuery, submitDecision, retryPending, refresh,
    isSubmitting, hasUncertainDecision, error, storageUnavailable } = useRestoreReview(planId);
  const [consent, setConsent] = useState<{ scope: string; acknowledged: boolean } | null>(null);
  const review = reviewQuery.data;
  const decision = decisionQuery.data?.current;
  const approvalExpired = decision?.decision === 'approved' && !(Date.parse(decision.expiresAt) > now.getTime());
  const planExpired = Boolean(review) && !(Date.parse(review?.expiresAt ?? '') > now.getTime());
  const fetching = reviewQuery.isFetching || decisionQuery.isFetching;
  const displayReview = review?.kind === 'restore' && review.id === planId && !reviewQuery.isError;
  const scope = JSON.stringify([orgId, userId, planId, review, decision?.id, approvalExpired]);
  const acknowledged = consent?.scope === scope && consent.acknowledged;
  const approved = decision?.decision === 'approved' && !approvalExpired;
  const canDecide = Boolean(displayReview && decisionQuery.data && !decisionQuery.isError && !fetching
    && !planExpired && !isSubmitting && !hasUncertainDecision && !storageUnavailable);
  const canApprove = canDecide && acknowledged && !approved;
  const canReject = canDecide && decision?.decision !== 'rejected';
  const visibleError = reviewQuery.error ?? decisionQuery.error ?? error;
  const message = visibleError instanceof ApiError
    ? visibleError.status === 409 ? common('errorStale') : visibleError.status === 410 ? common('errorExpired')
      : visibleError.status === 401 || visibleError.status === 403 ? common('errorForbidden')
        : visibleError.status === 404 ? common('errorMissing') : common('errorGeneric') : common('errorGeneric');
  const decisionLabel = approvalExpired ? common('decisionExpired') : decision?.decision === 'approved' ? common('decisionApproved')
    : decision?.decision === 'rejected' ? common('decisionRejected') : common('decisionNone');
  const dateLabel = (value: string): string => {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? format.dateTime(date, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  };

  if (!planId) return <div className="space-y-6" data-testid="restore-review"><PageHeader title={t('title')} />
    <p role="alert" className="text-sm text-[color:var(--tone-error-fg)]">{t('invalidLink')}</p></div>;

  return <div className="space-y-6" data-testid="restore-review" aria-busy={fetching || isSubmitting}>
    <PageHeader title={t('title')} description={t('description')} actions={
      <Button type="button" variant="secondary" className="min-h-11 w-full sm:w-auto" onClick={refresh}
        disabled={isSubmitting || fetching} data-testid="restore-refresh"><RefreshCw aria-hidden className="h-4 w-4" />{common('refresh')}</Button>
    } />
    {(reviewQuery.isPending || decisionQuery.isPending) && <p role="status" className="flex items-center gap-2 text-sm text-[color:var(--text-2)]">
      <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />{common('loading')}</p>}
    {visibleError && <QueryError message={message} error={visibleError} guidance={common('errorGuidance')} onRetry={refresh}
      className="[&_button]:min-h-11" testId="restore-review-error" />}
    {review && !displayReview && !visibleError && <p role="alert" className="text-sm text-[color:var(--tone-error-fg)]">{t('invalidLink')}</p>}
    {storageUnavailable && <p role="alert" className="rounded-md border border-[color:var(--border-1)] bg-[color:var(--tone-warning-bg)] p-4 text-sm text-[color:var(--tone-warning-fg)]">{common('storageUnavailable')}</p>}
    {hasUncertainDecision && <Card data-testid="restore-uncertain-decision"><CardContent>
      <p role="status" className="text-sm text-[color:var(--text-2)]">{common('uncertain')}</p>
      <Button type="button" variant="secondary" className="min-h-11 w-full sm:w-auto" disabled={isSubmitting}
        onClick={retryPending} data-testid="restore-retry-decision">{common('retryDecision')}</Button>
    </CardContent></Card>}
    {displayReview && review && <>
      <Card><CardHeader><CardTitle as="h2">{t('targetTitle')}</CardTitle></CardHeader><CardContent>
        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          <div className="min-w-0 space-y-1"><dt className="text-[color:var(--text-2)]">{common('screenLabel')}</dt>
            <dd className="break-words font-medium text-[color:var(--text-1)]" data-testid="restore-target-name">{review.context.target.name}</dd>
            <dd className="break-all text-[color:var(--text-2)]">{review.context.target.slug}</dd></div>
          <div className="min-w-0 space-y-1"><dt className="text-[color:var(--text-2)]">{common('screenIdLabel')}</dt>
            <dd className="break-all font-mono text-xs text-[color:var(--text-1)]">{review.context.target.id}</dd></div>
          <div className="space-y-1"><dt className="text-[color:var(--text-2)]">{common('targetDimensions')}</dt>
            <dd>{review.context.target.width} × {review.context.target.height} px</dd></div>
          <div className="space-y-1"><dt className="text-[color:var(--text-2)]">{common('planExpires')}</dt>
            <dd><time dateTime={review.expiresAt}>{dateLabel(review.expiresAt)}</time></dd></div>
        </dl>
        {planExpired && <p role="alert" className="rounded-md bg-[color:var(--tone-warning-bg)] p-4 text-sm text-[color:var(--tone-warning-fg)]" data-testid="restore-expired">{t('planExpired')}</p>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle as="h2">{t('assignmentTitle')}</CardTitle></CardHeader><CardContent>
        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          <div className="min-w-0 space-y-1"><dt className="text-[color:var(--text-2)]">{t('currentBinding')}</dt>
            <dd className="break-all font-mono text-xs" data-testid="restore-current-programme">{review.context.priorAssignment.playlistId ?? t('inheritance')}</dd></div>
          <div className="min-w-0 space-y-1"><dt className="text-[color:var(--text-2)]">{t('previousBinding')}</dt>
            <dd className="break-words font-medium" data-testid="restore-destination">{review.restoreTo.mode === 'inherit' ? t('inheritance') : review.restoreTo.playlistName ?? review.restoreTo.playlistId}</dd>
            {review.restoreTo.playlistId && <dd className="break-all font-mono text-xs text-[color:var(--text-2)]">{review.restoreTo.playlistId}</dd>}</div>
          <div className="min-w-0 space-y-1"><dt className="text-[color:var(--text-2)]">{t('sourcePublication')}</dt>
            <dd className="break-all font-mono text-xs">{review.publicationOperationId}</dd></div>
          <div className="space-y-1"><dt className="text-[color:var(--text-2)]">{t('sourceCommittedAt')}</dt>
            <dd><time dateTime={review.sourceCommittedAt}>{dateLabel(review.sourceCommittedAt)}</time></dd></div>
        </dl>
        {review.restoreTo.mode === 'inherit' && <p className="text-sm text-[color:var(--text-2)]">{t('inheritanceHint')}</p>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle as="h2">{common('decisionTitle')}</CardTitle></CardHeader><CardContent>
        <p role="status" aria-live="polite" className="font-medium text-[color:var(--text-1)]" data-testid="restore-decision-state">{decisionLabel}</p>
        {decision && <dl className="grid gap-4 text-sm sm:grid-cols-2">
          <div className="space-y-1"><dt className="text-[color:var(--text-2)]">{common('decisionAt')}</dt><dd><time dateTime={decision.createdAt}>{dateLabel(decision.createdAt)}</time></dd></div>
          <div className="space-y-1"><dt className="text-[color:var(--text-2)]">{common('decisionExpires')}</dt><dd><time dateTime={decision.expiresAt}>{dateLabel(decision.expiresAt)}</time></dd></div>
        </dl>}
        <p className="text-sm text-[color:var(--text-2)]">{t('notRestored')}</p>
        {!approved && <CheckboxField checked={acknowledged} disabled={!canDecide} align="start"
          labelClassName="min-h-11 text-sm text-[color:var(--text-1)]" data-testid="restore-acknowledge"
          onChange={event => setConsent({ scope, acknowledged: event.target.checked })}>{t('acknowledge', { screen: review.context.target.name })}</CheckboxField>}
        <div className="flex flex-col gap-2 sm:flex-row">
          {!approved && <Button type="button" className="min-h-11 w-full sm:w-auto" disabled={!canApprove} data-testid="restore-approve"
            onClick={() => { if (canApprove) submitDecision('approved'); }}>{isSubmitting ? common('submitting') : common('approve')}</Button>}
          <Button type="button" variant="secondary" className="min-h-11 w-full sm:w-auto" disabled={!canReject} data-testid="restore-reject"
            onClick={() => { if (canReject) submitDecision('rejected'); }}>{isSubmitting ? common('submitting') : decision?.decision === 'approved' ? common('withdraw') : common('reject')}</Button>
        </div>
      </CardContent></Card>
    </>}
  </div>;
}
