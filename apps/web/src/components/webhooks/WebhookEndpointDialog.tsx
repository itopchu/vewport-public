'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { notify } from '@/lib/notify';
import { AlertTriangle, Check, Copy, Webhook } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
  WebhookEventType,
  type CreateWebhookEndpointResponse,
  type WebhookEndpoint,
} from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Textarea } from '@/components/shared/textarea';
import { FormField } from '@/components/shared/form-field';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { CheckboxField } from '@/components/shared/checkbox';
import {
  createWebhookEndpoint,
  updateWebhookEndpoint,
} from '@/lib/webhooks-api';
import { useWebhooksStore } from '@/stores/webhooksStore';
import { formatErrorMessage, cn } from '@/lib/utils';

interface WebhookEndpointDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The endpoint being edited, or `null` for a blank create. */
  endpoint: WebhookEndpoint | null;
}

/** Form step: collecting input, or revealing the just-created secret. */
type Step = 'form' | 'reveal';

const EVENT_OPTIONS: readonly WebhookEventType[] = SUBSCRIBABLE_WEBHOOK_EVENT_TYPES;
const URL_RE = /^https?:\/\/.+/i;

/**
 * Create / edit dialog for a webhook endpoint.
 *
 * On create, after a successful POST the dialog switches to a one-time
 * `reveal` step that shows the signing secret — mirroring the API-keys
 * "reveal once" flow. The user must explicitly acknowledge the reveal
 * before the dialog closes. On edit there is no reveal step (the secret
 * is never re-shown — rotation is a separate action).
 */
export function WebhookEndpointDialog({
  open,
  onOpenChange,
  endpoint,
}: WebhookEndpointDialogProps): JSX.Element {
  const t = useTranslations('settings.webhooks.dialog');
  const tEvent = useTranslations('settings.webhooks.events');
  const tReveal = useTranslations('settings.webhooks.reveal');
  const tToast = useTranslations('settings.webhooks.toasts');
  const tCommon = useTranslations('common');

  const isEdit = endpoint !== null;
  const upsertEndpoint = useWebhooksStore((s) => s.upsertEndpoint);

  const [step, setStep] = useState<Step>('form');
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [selectedEvents, setSelectedEvents] = useState<WebhookEventType[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<{ url?: string; events?: string }>({});
  const [created, setCreated] = useState<CreateWebhookEndpointResponse | null>(
    null,
  );
  const [copied, setCopied] = useState(false);

  // Hydrate the form whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    setStep('form');
    setSubmitting(false);
    setErrors({});
    setCreated(null);
    setCopied(false);
    if (endpoint) {
      setUrl(endpoint.url);
      setDescription(endpoint.description ?? '');
      setSelectedEvents([...endpoint.eventTypes]);
      setEnabled(endpoint.enabled);
    } else {
      setUrl('');
      setDescription('');
      setSelectedEvents([]);
      setEnabled(true);
    }
  }, [open, endpoint]);

  const toggleEvent = (event: WebhookEventType): void => {
    setSelectedEvents((prev) =>
      prev.includes(event)
        ? prev.filter((e) => e !== event)
        : [...prev, event],
    );
  };

  const validate = (): boolean => {
    const next: { url?: string; events?: string } = {};
    const trimmedUrl = url.trim();
    if (trimmedUrl.length === 0) {
      next.url = t('validation.urlRequired');
    } else if (!URL_RE.test(trimmedUrl)) {
      next.url = t('validation.urlInvalid');
    }
    if (selectedEvents.length === 0) {
      next.events = t('validation.eventsRequired');
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (): Promise<void> => {
    if (!validate()) return;
    setSubmitting(true);
    try {
      const trimmedDescription = description.trim();
      if (isEdit && endpoint) {
        const updated = await updateWebhookEndpoint(endpoint.id, {
          url: url.trim(),
          eventTypes: selectedEvents,
          description:
            trimmedDescription.length > 0 ? trimmedDescription : null,
          enabled,
        });
        upsertEndpoint(updated);
        notify.success(tToast('updated'));
        onOpenChange(false);
      } else {
        const response = await createWebhookEndpoint({
          url: url.trim(),
          eventTypes: selectedEvents,
          description:
            trimmedDescription.length > 0 ? trimmedDescription : undefined,
          enabled,
        });
        // Store the redacted view (no plaintext secret).
        upsertEndpoint({
          id: response.id,
          organizationId: response.organizationId,
          url: response.url,
          enabled: response.enabled,
          eventTypes: response.eventTypes,
          description: response.description,
          secretHint: response.secretHint,
          createdAt: response.createdAt,
          updatedAt: response.updatedAt,
        });
        setCreated(response);
        setStep('reveal');
      }
    } catch (error: unknown) {
      notify.error(
        tToast('saveFailed', { message: formatErrorMessage(error) }),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async (): Promise<void> => {
    if (!created) return;
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(created.secret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
      notify.success(tReveal('copied'));
    } catch (error: unknown) {
      notify.error(
        tReveal('copyFailed', { message: formatErrorMessage(error) }),
      );
    }
  };

  const handleDialogChange = (next: boolean): void => {
    // Prevent closing mid-reveal — the secret must be acknowledged.
    if (!next && step === 'reveal') {
      return;
    }
    onOpenChange(next);
  };

  const title = useMemo(
    () => (isEdit ? t('editTitle') : t('createTitle')),
    [isEdit, t],
  );

  return (
    <Dialog open={open} onOpenChange={handleDialogChange}>
      <DialogContent hideCloseButton={step === 'reveal'}>
        {step === 'form' ? (
          <div>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <Webhook className="h-5 w-5 text-accent-primary" />
                <DialogTitle>{title}</DialogTitle>
              </div>
              <DialogDescription>{t('description')}</DialogDescription>
            </DialogHeader>

            <div className="my-4 space-y-4">
              <FormField
                label={t('urlLabel')}
                required
                error={errors.url}
                hint={t('urlHint')}
              >
                {(props) => (
                  <Input
                    {...props}
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://example.com/webhooks/vewport"
                    maxLength={2048}
                    autoFocus
                    disabled={submitting}
                  />
                )}
              </FormField>

              <div className="space-y-1.5">
                <span className="text-sm font-medium text-text-secondary">
                  {t('eventsLabel')}
                  <span className="ml-0.5 text-status-error">*</span>
                </span>
                <div className="space-y-2 rounded-md border border-border p-3">
                  {EVENT_OPTIONS.map((event) => (
                    <CheckboxField
                      key={event}
                      align="start"
                      checked={selectedEvents.includes(event)}
                      onChange={() => toggleEvent(event)}
                      disabled={submitting}
                    >
                      <span className="min-w-0">
                        <span className="block text-sm text-text-primary">
                          {tEvent(event.replace(/\./g, '-') + '.label')}
                        </span>
                        <span className="block text-xs text-text-tertiary">
                          {tEvent(event.replace(/\./g, '-') + '.description')}
                        </span>
                      </span>
                    </CheckboxField>
                  ))}
                </div>
                {errors.events && (
                  <p className="text-xs text-status-error">{errors.events}</p>
                )}
              </div>

              <FormField
                label={t('descriptionLabel')}
                hint={t('descriptionHint')}
              >
                {(props) => (
                  <Textarea
                    {...props}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={t('descriptionPlaceholder')}
                    maxLength={500}
                    rows={2}
                    disabled={submitting}
                  />
                )}
              </FormField>

              <CheckboxField
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                disabled={submitting}
              >
                <span className="text-sm text-text-primary">
                  {t('enabledLabel')}
                </span>
              </CheckboxField>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                onClick={() => onOpenChange(false)}
                disabled={submitting}
              >
                {tCommon('cancel')}
              </Button>
              <Button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={submitting}
              >
                {submitting && <LoadingSpinner size={16} className="mr-2" />}
                {isEdit ? t('saveSubmit') : t('createSubmit')}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          created && (
            <div>
              <DialogHeader>
                <div className="flex items-center gap-2">
                  <Webhook className="h-5 w-5 text-accent-primary" />
                  <DialogTitle>{tReveal('title')}</DialogTitle>
                </div>
                <DialogDescription>{tReveal('description')}</DialogDescription>
              </DialogHeader>

              <div className="my-4 space-y-3">
                <div className="flex items-center gap-2 rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{tReveal('warning')}</span>
                </div>

                <div className="flex items-stretch gap-2">
                  <code
                    className="flex-1 select-all overflow-x-auto rounded-md border border-border bg-bg-tertiary px-3 py-2 font-mono text-sm text-text-primary"
                    aria-label={tReveal('codeLabel')}
                  >
                    {created.secret}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className={cn(
                      'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border text-text-secondary transition-colors',
                      'hover:border-[color:var(--border-2)] hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
                    )}
                    aria-label={tReveal('copyAria')}
                  >
                    {copied ? (
                      <Check className="h-4 w-4" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                  </button>
                </div>

                <p className="text-xs text-text-tertiary">
                  {tReveal.rich('headerHint', {
                    code: (chunks: ReactNode) => (
                      <span className="font-mono">{chunks}</span>
                    ),
                  })}
                </p>
              </div>

              <DialogFooter>
                <Button type="button" onClick={() => onOpenChange(false)}>
                  {tReveal('acknowledge')}
                </Button>
              </DialogFooter>
            </div>
          )
        )}
      </DialogContent>
    </Dialog>
  );
}
