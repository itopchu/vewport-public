'use client';

import { useEffect, useRef, useState } from 'react';
import { notify } from '@/lib/notify';
import {
  BookOpen,
  History,
  Pencil,
  Plus,
  Send,
  Trash2,
  Webhook as WebhookIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
  WebhookEventType,
  type WebhookEndpoint,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shared/card';
import { Badge } from '@/components/shared/badge';
import { QueryError } from '@/components/shared/query-error';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { Select } from '@/components/shared/select';
import { useConfirm } from '@/components/shared/confirm-dialog';
import {
  selectWebhookEndpointsSorted,
  useWebhooksStore,
} from '@/stores/webhooksStore';
import {
  useDeleteWebhookEndpoint,
  useSendWebhookTest,
  useWebhookEndpointsList,
} from '@/hooks/useWebhooks';
import { formatErrorMessage } from '@/lib/utils';
import { WebhookEndpointDialog } from '@/components/webhooks/WebhookEndpointDialog';
import { WebhookDeliveriesDialog } from '@/components/webhooks/WebhookDeliveriesDialog';
import { WebhookEventDocsDialog } from '@/components/webhooks/WebhookEventDocsDialog';

/**
 * Settings → Webhooks section.
 *
 * Lists an organization's outbound-webhook endpoints, opens the
 * create/edit dialog, and exposes per-row actions: send a test event,
 * view the recent-deliveries log, edit, and delete. Mirrors the
 * {@link ApiKeysSettingsCard} structure — a card with a table + a
 * create dialog + per-row actions.
 *
 * A webhook lets Vewport POST a signed event to a customer URL
 * when an org event occurs (a screen going offline, a schedule
 * changing, a member being invited).
 */
export function WebhooksSettingsCard(): JSX.Element {
  const t = useTranslations('settings.webhooks');
  const tCol = useTranslations('settings.webhooks.col');
  const tEvent = useTranslations('settings.webhooks.events');
  const tStatus = useTranslations('settings.webhooks.status');
  const tToast = useTranslations('settings.webhooks.toasts');
  const tCommon = useTranslations('common');

  const { confirm, confirmElement } = useConfirm();

  // TanStack Query owns the read lifecycle; the query mirrors its result
  // into the Zustand store on success, so the rendered list (and the
  // create/edit dialog's direct `upsertEndpoint` writes) share one source.
  const { isLoading: loading, isError, error: queryError, refetch: refetchEndpoints } =
    useWebhookEndpointsList();
  const error = isError ? formatErrorMessage(queryError, tCommon('unexpectedError')) : null;
  const endpoints = useWebhooksStore(selectWebhookEndpointsSorted);

  const deleteMut = useDeleteWebhookEndpoint();
  const sendTestMut = useSendWebhookTest();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<WebhookEndpoint | null>(null);
  const [deliveriesTarget, setDeliveriesTarget] =
    useState<WebhookEndpoint | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [docsOpen, setDocsOpen] = useState(false);
  // Per-endpoint "next test event" selection. Persists only while
  // the page is mounted — the goal is to let an integrator preview
  // every event type one after the other without re-picking.
  const [testEventByEndpoint, setTestEventByEndpoint] = useState<
    Record<string, WebhookEventType>
  >({});

  // Surface a load failure as a toast in addition to the inline Alert,
  // matching the pre-migration behavior. Reacts to query error state —
  // the data fetch itself now lives in `useWebhookEndpointsList`. The ref
  // de-dupes so a single failure toasts once, not on every re-render.
  const loadErrorToastedRef = useRef<string | null>(null);
  useEffect(() => {
    if (error) {
      if (loadErrorToastedRef.current !== error) {
        loadErrorToastedRef.current = error;
        notify.error(tToast('loadFailed', { message: error }));
      }
    } else {
      loadErrorToastedRef.current = null;
    }
  }, [error, tToast]);

  const openCreate = (): void => {
    setEditTarget(null);
    setDialogOpen(true);
  };

  const openEdit = (endpoint: WebhookEndpoint): void => {
    setEditTarget(endpoint);
    setDialogOpen(true);
  };

  const handleSendTest = async (endpoint: WebhookEndpoint): Promise<void> => {
    setBusyId(endpoint.id);
    try {
      const eventType = testEventByEndpoint[endpoint.id] ?? WebhookEventType.PING;
      await sendTestMut.mutateAsync({ id: endpoint.id, eventType });
      notify.success(tToast('testSent'));
    } catch (err: unknown) {
      notify.error(tToast('testFailed', { message: formatErrorMessage(err, tCommon('unexpectedError')) }));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (endpoint: WebhookEndpoint): Promise<void> => {
    const confirmed = await confirm({
      title: t('deleteDialog.title'),
      body: t('deleteDialog.body', { url: endpoint.url }),
      confirmLabel: t('deleteDialog.confirm'),
      destructive: true,
    });
    if (!confirmed) return;
    setBusyId(endpoint.id);
    try {
      await deleteMut.mutateAsync(endpoint.id);
      notify.success(tToast('deleted'));
    } catch (err: unknown) {
      notify.error(tToast('deleteFailed', { message: formatErrorMessage(err, tCommon('unexpectedError')) }));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card data-testid="webhooks-settings-card">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <WebhookIcon className="mt-0.5 h-6 w-6 shrink-0 text-[var(--accent)]" />
            <div>
              <CardTitle>{t('title')}</CardTitle>
              <CardDescription>{t('description')}</CardDescription>
            </div>
          </div>
          <Button size="sm" onClick={openCreate}>
            <Plus className="h-4 w-4" />
            {t('create')}
          </Button>
        </div>
      </CardHeader>

      <CardContent>
        <div
          className="mb-4 space-y-2 rounded-md border border-border bg-bg-tertiary/40 p-4 text-sm text-text-secondary"
          data-testid="webhooks-explainer"
        >
          <p>{t('explainer.what')}</p>
          <p>{t('explainer.signed')}</p>
          <div className="pt-1">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setDocsOpen(true)}
              data-testid="webhooks-open-docs"
            >
              <BookOpen className="h-3.5 w-3.5" />
              {t('explainer.viewDocs')}
            </Button>
          </div>
        </div>

        {isError && !loading && (
          <QueryError
            testId="webhooks-error"
            message={t('loadErrorTitle')}
            error={queryError}
            onRetry={() => void refetchEndpoints()}
            className="mb-4"
          />
        )}

        {loading ? (
          <div className="py-10">
            <LoadingSpinner label={t('loading')} />
          </div>
        ) : endpoints.length === 0 ? (
          <div className="rounded-md border border-dashed border-border px-4 py-10 text-center">
            <p className="text-sm text-text-secondary">{t('empty')}</p>
          </div>
        ) : (
          <ul className="space-y-3" data-testid="webhook-endpoints-list">
            {endpoints.map((endpoint) => (
              <li
                key={endpoint.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border p-4"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-mono text-sm text-text-primary">
                      {endpoint.url}
                    </span>
                    {endpoint.enabled ? (
                      <Badge tone="success" size="sm">
                        {tStatus('enabled')}
                      </Badge>
                    ) : (
                      <Badge tone="neutral" size="sm">
                        {tStatus('disabled')}
                      </Badge>
                    )}
                  </div>
                  {endpoint.description && (
                    <p className="mt-1 text-sm text-text-secondary">
                      {endpoint.description}
                    </p>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {endpoint.eventTypes.map((event) => (
                      <span
                        key={event}
                        className="rounded-full bg-bg-tertiary px-2 py-0.5 text-xs text-text-tertiary"
                      >
                        {tEvent(event.replace(/\./g, '-') + '.label')}
                      </span>
                    ))}
                  </div>
                  <p className="mt-1.5 font-mono text-xs text-text-tertiary">
                    {tCol('secret')}: …{endpoint.secretHint}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  <Select
                    aria-label={t('testEventLabel')}
                    value={
                      testEventByEndpoint[endpoint.id] ?? WebhookEventType.PING
                    }
                    onChange={(e) =>
                      setTestEventByEndpoint((prev) => ({
                        ...prev,
                        [endpoint.id]: e.target.value as WebhookEventType,
                      }))
                    }
                    disabled={busyId === endpoint.id}
                    className="h-8 max-w-[12rem] text-xs"
                    data-testid="webhook-test-event-select"
                  >
                    <option value={WebhookEventType.PING}>
                      {tEvent('ping.label')}
                    </option>
                    {SUBSCRIBABLE_WEBHOOK_EVENT_TYPES.map((eventType) => (
                      <option key={eventType} value={eventType}>
                        {tEvent(eventType.replace(/\./g, '-') + '.label')}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleSendTest(endpoint)}
                    disabled={busyId === endpoint.id}
                    data-testid="webhook-send-test"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {t('sendTest')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeliveriesTarget(endpoint)}
                    disabled={busyId === endpoint.id}
                    aria-label={t('viewDeliveries')}
                  >
                    <History className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openEdit(endpoint)}
                    disabled={busyId === endpoint.id}
                    aria-label={t('edit')}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleDelete(endpoint)}
                    disabled={busyId === endpoint.id}
                    aria-label={tCommon('delete')}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <WebhookEndpointDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditTarget(null);
        }}
        endpoint={editTarget}
      />
      <WebhookDeliveriesDialog
        endpoint={deliveriesTarget}
        onClose={() => setDeliveriesTarget(null)}
      />
      <WebhookEventDocsDialog open={docsOpen} onOpenChange={setDocsOpen} />
      {confirmElement}
    </Card>
  );
}
