'use client';

import { useCallback, useState } from 'react';
import { Loader2, Play, RefreshCw } from 'lucide-react';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { DesignPreviewModal } from '@/components/designer/DesignPreviewModal';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/shared/card';
import { CheckboxField } from '@/components/shared/checkbox';
import { QueryError } from '@/components/shared/query-error';
import { useRegisterOrgFonts } from '@/hooks/useOrgFonts';
import { usePublicationReview } from '@/hooks/usePublicationReview';
import { ApiError } from '@/lib/api-client';
import { useAuthStore } from '@/stores/authStore';

interface PreviewConsent {
  scope: string;
  ready: boolean;
  acknowledged: boolean;
}

export function PublicationReviewPage({ planId }: { planId: string }): JSX.Element {
  const t = useTranslations('agentPublication');
  const format = useFormatter();
  const now = useNow({ updateInterval: 1000 });
  const userId = useAuthStore(state => state.user?.id);
  const orgId = useAuthStore(state => state.activeOrgId);
  useRegisterOrgFonts();
  const {
    reviewQuery, decisionQuery, submitDecision, retryPending, refresh,
    isSubmitting, hasUncertainDecision, error, storageUnavailable,
  } = usePublicationReview(planId);
  const [previewScope, setPreviewScope] = useState<string | null>(null);
  const [consent, setConsent] = useState<PreviewConsent | null>(null);
  const review = reviewQuery.data;
  const decision = decisionQuery.data?.current;
  const approvalExpired = decision?.decision === 'approved' && Date.parse(decision.expiresAt) <= now.getTime();
  const scope = JSON.stringify([orgId, userId, planId, review?.draft.sha256, review?.expiresAt, decision?.id, approvalExpired]);
  const previewReady = consent?.scope === scope && consent.ready;
  const acknowledged = consent?.scope === scope && consent.acknowledged;
  const expiresAt = Date.parse(review?.expiresAt ?? '');
  const planExpired = Boolean(review) && (!Number.isFinite(expiresAt) || expiresAt <= now.getTime());
  const currentlyApproved = decision?.decision === 'approved' && !approvalExpired;
  const queryError = reviewQuery.error ?? decisionQuery.error;
  const visibleError = queryError ?? error;
  const fetching = reviewQuery.isFetching || decisionQuery.isFetching;
  const displayReview = Boolean(review && !reviewQuery.isError);
  const canDecide = Boolean(displayReview && decisionQuery.data && !decisionQuery.isError
    && !fetching && !planExpired && !isSubmitting && !hasUncertainDecision && !storageUnavailable);
  const canApprove = canDecide && previewReady && acknowledged && !currentlyApproved;
  const canReject = canDecide && decision?.decision !== 'rejected';
  const getDesignData = useCallback(() => reviewQuery.isError ? null : review?.body.canvas ?? null, [review, reviewQuery.isError]);
  const onPreviewReady = useCallback(() => {
    setConsent(previous => ({ scope, ready: true, acknowledged: previous?.scope === scope && previous.acknowledged }));
  }, [scope]);
  const dateLabel = (value: string): string => {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? format.dateTime(date, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  };
  const errorMessage = visibleError instanceof ApiError
    ? visibleError.status === 409 ? t('errorStale')
      : visibleError.status === 410 ? t('errorExpired')
        : visibleError.status === 401 || visibleError.status === 403 ? t('errorForbidden')
          : visibleError.status === 404 ? t('errorMissing') : t('errorGeneric')
    : t('errorGeneric');
  const decisionLabel = approvalExpired ? t('decisionExpired')
    : decision?.decision === 'approved' ? t('decisionApproved')
      : decision?.decision === 'rejected' ? t('decisionRejected') : t('decisionNone');

  return (
    <div className="space-y-6" data-testid="publication-review" aria-busy={isSubmitting || fetching}>
      <PageHeader title={t('title')} description={t('description')} actions={
        <Button type="button" variant="secondary" className="min-h-11 w-full sm:w-auto" onClick={refresh}
          disabled={isSubmitting || fetching} data-testid="publication-refresh">
          <RefreshCw aria-hidden className="h-4 w-4" />{t('refresh')}
        </Button>
      } />

      {(reviewQuery.isPending || decisionQuery.isPending) && (
        <p role="status" className="flex items-center gap-2 text-sm text-[color:var(--text-2)]">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />{t('loading')}
        </p>
      )}
      {visibleError && <QueryError message={errorMessage} error={visibleError} guidance={t('errorGuidance')}
        onRetry={refresh} className="[&_button]:min-h-11" testId="publication-review-error" />}
      {storageUnavailable && (
        <p role="alert" className="rounded-md border border-[color:var(--border-1)] bg-[color:var(--tone-warning-bg)] p-4 text-sm text-[color:var(--tone-warning-fg)]">
          {t('storageUnavailable')}
        </p>
      )}
      {hasUncertainDecision && (
        <Card data-testid="publication-uncertain-decision">
          <CardContent>
            <p role="status" className="text-sm text-[color:var(--text-2)]">{t('uncertain')}</p>
            <Button type="button" variant="secondary" className="min-h-11 w-full sm:w-auto"
              onClick={retryPending} disabled={isSubmitting} data-testid="publication-retry-decision">
              {t('retryDecision')}
            </Button>
          </CardContent>
        </Card>
      )}

      {displayReview && review && (
        <>
          <Card>
            <CardHeader><CardTitle as="h2">{t('targetTitle')}</CardTitle></CardHeader>
            <CardContent>
              <dl className="grid gap-4 text-sm sm:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <dt className="text-[color:var(--text-2)]">{t('designLabel')}</dt>
                  <dd className="break-words font-medium text-[color:var(--text-1)]">{review.body.spec.name}</dd>
                </div>
                <div className="min-w-0 space-y-1">
                  <dt className="text-[color:var(--text-2)]">{t('screenLabel')}</dt>
                  <dd className="break-words font-medium text-[color:var(--text-1)]" data-testid="publication-target-name">{review.context.target.name}</dd>
                  <dd className="break-all text-[color:var(--text-2)]">{review.context.target.slug}</dd>
                </div>
                <div className="min-w-0 space-y-1">
                  <dt className="text-[color:var(--text-2)]">{t('screenIdLabel')}</dt>
                  <dd className="break-all font-mono text-xs text-[color:var(--text-1)]">{review.context.target.id}</dd>
                </div>
                <div className="space-y-1">
                  <dt className="text-[color:var(--text-2)]">{t('targetDimensions')}</dt>
                  <dd className="text-[color:var(--text-1)]">{review.context.target.width} × {review.context.target.height} px</dd>
                </div>
                <div className="space-y-1">
                  <dt className="text-[color:var(--text-2)]">{t('designDimensions')}</dt>
                  <dd className="text-[color:var(--text-1)]">{review.body.canvas.width} × {review.body.canvas.height} px</dd>
                </div>
                <div className="space-y-1">
                  <dt className="text-[color:var(--text-2)]">{t('planExpires')}</dt>
                  <dd className="text-[color:var(--text-1)]"><time dateTime={review.expiresAt}>{dateLabel(review.expiresAt)}</time></dd>
                </div>
              </dl>
              {planExpired && <p role="alert" className="rounded-md bg-[color:var(--tone-warning-bg)] p-4 text-sm text-[color:var(--tone-warning-fg)]" data-testid="publication-expired">{t('planExpired')}</p>}
              <Button type="button" variant="secondary" className="min-h-11 w-full sm:w-auto" data-testid="publication-preview"
                disabled={planExpired || isSubmitting || hasUncertainDecision}
                onClick={() => { setConsent({ scope, ready: false, acknowledged: false }); setPreviewScope(scope); }}>
                <Play aria-hidden className="h-4 w-4" />{t('preview')}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle as="h2">{t('decisionTitle')}</CardTitle></CardHeader>
            <CardContent>
              <p role="status" aria-live="polite" className="font-medium text-[color:var(--text-1)]" data-testid="publication-decision-state">{decisionLabel}</p>
              {decision && <dl className="grid gap-4 text-sm sm:grid-cols-2">
                <div className="space-y-1"><dt className="text-[color:var(--text-2)]">{t('decisionAt')}</dt>
                  <dd><time dateTime={decision.createdAt}>{dateLabel(decision.createdAt)}</time></dd></div>
                <div className="space-y-1"><dt className="text-[color:var(--text-2)]">{t('decisionExpires')}</dt>
                  <dd><time dateTime={decision.expiresAt}>{dateLabel(decision.expiresAt)}</time></dd></div>
              </dl>}
              <p className="text-sm text-[color:var(--text-2)]">{t('notPublished')}</p>
              {!currentlyApproved && <>
                {!previewReady && <p className="text-sm text-[color:var(--text-2)]">{t('previewHint')}</p>}
                <CheckboxField checked={acknowledged} disabled={!canDecide || !previewReady}
                  onChange={event => setConsent({ scope, ready: previewReady, acknowledged: event.target.checked })}
                  align="start" labelClassName="min-h-11 text-sm text-[color:var(--text-1)]"
                  data-testid="publication-acknowledge">
                  {t('acknowledge', { screen: review.context.target.name })}
                </CheckboxField>
              </>}
              <div className="flex flex-col gap-2 sm:flex-row">
                {!currentlyApproved && <Button type="button" className="min-h-11 w-full sm:w-auto" disabled={!canApprove}
                  onClick={() => { if (canApprove) submitDecision('approved'); }} data-testid="publication-approve">
                  {isSubmitting ? t('submitting') : t('approve')}
                </Button>}
                <Button type="button" variant="secondary" className="min-h-11 w-full sm:w-auto" disabled={!canReject}
                  onClick={() => { if (canReject) submitDecision('rejected'); }} data-testid="publication-reject">
                  {isSubmitting ? t('submitting') : decision?.decision === 'approved' ? t('withdraw') : t('reject')}
                </Button>
              </div>
            </CardContent>
          </Card>
          <DesignPreviewModal open={previewScope === scope && !planExpired} onOpenChange={open => { if (!open) setPreviewScope(null); }}
            getDesignData={getDesignData} onReady={onPreviewReady} />
        </>
      )}
    </div>
  );
}
