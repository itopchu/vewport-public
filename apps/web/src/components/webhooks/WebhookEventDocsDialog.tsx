'use client';

import { useState } from 'react';
import { notify } from '@/lib/notify';
import { Copy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  WEBHOOK_EVENT_DOCS,
  WebhookEventType,
  type WebhookEventPayload,
} from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { cn } from '@/lib/utils';

interface WebhookEventDocsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Settings -> Webhooks "What events does Vewport send?" docs panel.
 *
 * Renders every entry in {@link WEBHOOK_EVENT_DOCS} so integrators can
 * see at a glance:
 *  - the event key (the value they subscribe to + that ships on the
 *    `X-Vewport-Event` header),
 *  - when it fires, in plain English,
 *  - a representative full request envelope (event + deliveryId +
 *    organizationId + occurredAt + data) — the exact shape their
 *    handler will receive.
 *
 * Each sample is one-click copyable so it can be pasted straight into
 * a fixture or a curl command.
 */
export function WebhookEventDocsDialog({
  open,
  onOpenChange,
}: WebhookEventDocsDialogProps): JSX.Element {
  const t = useTranslations('settings.webhooks.docs');
  const tEvent = useTranslations('settings.webhooks.events');
  // Deterministic order: subscribable events first, then PING.
  const eventOrder: WebhookEventType[] = [
    WebhookEventType.SCREEN_OFFLINE,
    WebhookEventType.SCREEN_ONLINE,
    WebhookEventType.SCHEDULE_CHANGED,
    WebhookEventType.MEMBER_INVITED,
    WebhookEventType.PING,
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <section
          className="space-y-2 rounded-md border border-border bg-bg-tertiary/40 p-4 text-sm text-text-secondary"
          data-testid="webhook-docs-envelope"
        >
          <h3 className="text-sm font-semibold text-text-primary">
            {t('envelopeHeading')}
          </h3>
          <p>{t('envelopeBody')}</p>
          <ul className="ml-4 list-disc space-y-1 font-mono text-xs">
            <li>
              <code>X-Vewport-Event</code> — {t('headerEvent')}
            </li>
            <li>
              <code>X-Vewport-Delivery</code> — {t('headerDelivery')}
            </li>
            <li>
              <code>X-Vewport-Signature</code> — {t('headerSignature')}
            </li>
          </ul>
        </section>

        <div
          className="space-y-4 overflow-y-auto pr-1"
          style={{ maxHeight: '32rem' }}
          data-testid="webhook-docs-list"
        >
          {eventOrder.map((eventType) => (
            <EventDocCard
              key={eventType}
              eventType={eventType}
              labelKey={eventType.replace(/\./g, '-') + '.label'}
              tEvent={tEvent}
              t={t}
            />
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface EventDocCardProps {
  eventType: WebhookEventType;
  labelKey: string;
  tEvent: (key: string) => string;
  t: (key: string) => string;
}

function EventDocCard({
  eventType,
  labelKey,
  tEvent,
  t,
}: EventDocCardProps): JSX.Element {
  const [copied, setCopied] = useState(false);
  const doc = WEBHOOK_EVENT_DOCS[eventType];
  // The full envelope a receiver actually sees on the wire.
  const samplePayload: WebhookEventPayload = {
    event: eventType,
    deliveryId: '00000000-0000-0000-0000-000000000000',
    organizationId: '00000000-0000-0000-0000-000000000001',
    occurredAt: '2026-05-23T17:42:08.512Z',
    data: doc.sampleData,
  };
  const jsonText = JSON.stringify(samplePayload, null, 2);

  async function handleCopy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(jsonText);
      setCopied(true);
      notify.success(t('copied'));
      setTimeout(() => setCopied(false), 1500);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      notify.error(t('copyFailed').replace('{message}', message));
    }
  }

  return (
    <article
      className="rounded-md border border-border bg-bg-secondary"
      data-testid={'webhook-docs-event-' + eventType}
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-2">
            <h4 className="text-sm font-semibold text-text-primary">
              {tEvent(labelKey)}
            </h4>
            <code className="rounded bg-bg-tertiary px-1.5 py-0.5 font-mono text-xs text-text-secondary">
              {eventType}
            </code>
          </div>
          <p className="mt-1 text-sm text-text-secondary">{doc.trigger}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void handleCopy()}
          data-testid={'webhook-docs-copy-' + eventType}
        >
          <Copy className="h-3.5 w-3.5" />
          {copied ? t('copied') : t('copy')}
        </Button>
      </header>
      <pre
        className={cn(
          'overflow-x-auto px-4 py-3 font-mono text-xs leading-relaxed text-text-primary',
        )}
      >
        {jsonText}
      </pre>
    </article>
  );
}
