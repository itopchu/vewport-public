'use client';

import { useEffect, useMemo, useState } from 'react';
import { notify } from '@/lib/notify';
import { History, RefreshCw } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import {
  WebhookDeliveryStatus,
  type WebhookDelivery,
  type WebhookEndpoint,
} from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { listWebhookDeliveries } from '@/lib/webhooks-api';
import { formatErrorMessage } from '@/lib/utils';

interface WebhookDeliveriesDialogProps {
  /** The endpoint whose deliveries are shown, or `null` when closed. */
  endpoint: WebhookEndpoint | null;
  onClose: () => void;
}

/** Maps a delivery status to a Badge tone. */
const STATUS_TONE: Record<WebhookDeliveryStatus, BadgeTone> = {
  [WebhookDeliveryStatus.PENDING]: 'warning',
  [WebhookDeliveryStatus.SUCCEEDED]: 'success',
  [WebhookDeliveryStatus.FAILED]: 'error',
};

/**
 * Read-only recent-deliveries log for a single webhook endpoint.
 *
 * Lists the last ~50 delivery attempts with status, HTTP response code,
 * attempt count, and a locale-aware timestamp — so a user can verify a
 * receiver is healthy or diagnose a failing one.
 */
export function WebhookDeliveriesDialog({
  endpoint,
  onClose,
}: WebhookDeliveriesDialogProps): JSX.Element {
  const t = useTranslations('settings.webhooks.deliveries');
  const tEvent = useTranslations('settings.webhooks.events');
  const tStatus = useTranslations('settings.webhooks.deliveryStatus');

  const locale = useLocale();
  const dateFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [locale],
  );

  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const endpointId = endpoint?.id ?? null;

  useEffect(() => {
    if (!endpointId) return;
    let cancelled = false;
    const load = async (): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const rows = await listWebhookDeliveries(endpointId);
        if (!cancelled) setDeliveries(rows);
      } catch (err: unknown) {
        if (!cancelled) {
          const msg = formatErrorMessage(err);
          setError(msg);
          notify.error(t('loadFailed', { message: msg }));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [endpointId, t]);

  const refresh = async (): Promise<void> => {
    if (!endpointId) return;
    setLoading(true);
    setError(null);
    try {
      const rows = await listWebhookDeliveries(endpointId);
      setDeliveries(rows);
    } catch (err: unknown) {
      const msg = formatErrorMessage(err);
      setError(msg);
      notify.error(t('loadFailed', { message: msg }));
    } finally {
      setLoading(false);
    }
  };

  const formatTimestamp = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '—' : dateFmt.format(date);
  };

  return (
    <Dialog
      open={endpoint !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-accent-primary" />
            <DialogTitle>{t('title')}</DialogTitle>
          </div>
          <DialogDescription>
            {endpoint ? t('description', { url: endpoint.url }) : ''}
          </DialogDescription>
        </DialogHeader>

        <div className="my-2 flex justify-end">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void refresh()}
            disabled={loading}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t('refresh')}
          </Button>
        </div>

        {error && !loading && (
          <Alert variant="error" title={t('loadErrorTitle')} className="mb-3">
            {error}
          </Alert>
        )}

        {loading ? (
          <div className="py-10">
            <LoadingSpinner label={t('loading')} />
          </div>
        ) : deliveries.length === 0 ? (
          <div className="rounded-md border border-dashed border-border px-4 py-10 text-center">
            <p className="text-sm text-text-secondary">{t('empty')}</p>
          </div>
        ) : (
          <div className="max-h-[24rem] overflow-y-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 border-b border-border bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-tertiary">
                <tr>
                  <th className="px-3 py-2.5 font-medium">{t('col.event')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('col.status')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('col.response')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('col.attempts')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('col.time')}</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.map((row) => (
                  <tr
                    key={row.id}
                    className="border-b border-border last:border-b-0"
                  >
                    <td className="px-3 py-2.5 text-text-primary">
                      {tEvent(row.eventType.replace(/\./g, '-') + '.label')}
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge tone={STATUS_TONE[row.status]} size="sm">
                        {tStatus(row.status)}
                      </Badge>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-text-secondary">
                      {row.responseStatus ?? '—'}
                    </td>
                    <td className="px-3 py-2.5 text-text-secondary">
                      {row.attempts}
                    </td>
                    <td
                      className="px-3 py-2.5 text-text-secondary"
                      title={
                        row.lastError ? t('errorTitle', { message: row.lastError }) : undefined
                      }
                    >
                      {formatTimestamp(row.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
