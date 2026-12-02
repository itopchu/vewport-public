'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, X } from 'lucide-react';
import {
  NOTIFICATION_RULE_MAX_CHANNELS,
  NOTIFICATION_RULE_MAX_DESCRIPTION,
  NotificationRuleKind,
  type NotificationChannel,
  type NotificationRule,
  type NotificationRuleConditions,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { Textarea } from '@/components/shared/textarea';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { CheckboxField } from '@/components/shared/checkbox';

/**
 * Create / edit dialog for a notification rule.
 *
 * Drives the custom-rule editor on {@link AlertsSettingsCard}: a kind
 * dropdown, the per-kind condition input (minutes for screen-offline,
 * percent for storage, none for pairing-code-expired), one or more
 * email addresses, and an enabled toggle. The same dialog edits an
 * existing rule when `rule` is supplied.
 */

export interface AlertRuleDraft {
  kind: NotificationRuleKind;
  enabled: boolean;
  conditions: NotificationRuleConditions;
  channels: NotificationChannel[];
  /**
   * Optional free-text note the operator wrote about this rule.
   * Always a string at the dialog boundary (empty string when blank);
   * the API client / service collapses `''` → `null` server-side.
   */
  description: string;
}

interface AlertRuleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The rule the form hydrates from, or `null` for a blank create.
   *
   * A rule with a non-empty `id` is an existing rule being *edited* (the
   * dialog shows the edit title + save button). A rule with an empty
   * `id` is a *preset prefill* — the form is pre-populated but the
   * dialog still presents as a create. The caller's submit handler is
   * responsible for routing preset prefills through the create path.
   */
  rule: NotificationRule | null;
  /** Persists the draft. Resolves once the API call succeeds. */
  onSubmit: (draft: AlertRuleDraft) => Promise<void>;
}

const KIND_OPTIONS: readonly NotificationRuleKind[] = [
  NotificationRuleKind.SCREEN_OFFLINE,
  NotificationRuleKind.STORAGE_THRESHOLD,
  NotificationRuleKind.PAIRING_CODE_EXPIRED,
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AlertRuleDialog({
  open,
  onOpenChange,
  rule,
  onSubmit,
}: AlertRuleDialogProps): JSX.Element {
  const t = useTranslations('settings.alerts.editor');
  const tKind = useTranslations('settings.alerts.kind');
  const tCommon = useTranslations('common');

  const [kind, setKind] = useState<NotificationRuleKind>(
    NotificationRuleKind.SCREEN_OFFLINE,
  );
  const [enabled, setEnabled] = useState(true);
  const [minutes, setMinutes] = useState('15');
  const [percent, setPercent] = useState('90');
  const [addresses, setAddresses] = useState<string[]>(['']);
  const [description, setDescription] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Hydrate the form whenever the dialog opens (for create or edit).
  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
    if (rule) {
      setKind(rule.kind);
      setEnabled(rule.enabled);
      const conds = rule.conditions as { minutes?: number; percent?: number };
      setMinutes(String(conds.minutes ?? 15));
      setPercent(String(conds.percent ?? 90));
      const emails = rule.channels
        .filter((c) => c.type === 'email')
        .map((c) => c.address);
      setAddresses(emails.length > 0 ? emails : ['']);
      // `description` may be null on a freshly-fetched rule, '' on a
      // preset prefill (the synthetic rule built by AlertsSettingsCard),
      // or undefined on rules served before the column shipped. Coerce
      // every shape to a string so the controlled textarea is stable.
      setDescription(rule.description ?? '');
    } else {
      setKind(NotificationRuleKind.SCREEN_OFFLINE);
      setEnabled(true);
      setMinutes('15');
      setPercent('90');
      setAddresses(['']);
      setDescription('');
    }
  }, [open, rule]);

  // A non-empty id ⇒ editing an existing rule. A null rule or a rule
  // with an empty id (a preset prefill) presents as a create.
  const isEdit = rule !== null && rule.id !== '';
  const trimmedAddresses = useMemo(
    () => addresses.map((a) => a.trim()).filter((a) => a.length > 0),
    [addresses],
  );

  const updateAddress = (index: number, value: string): void => {
    setAddresses((prev) => prev.map((a, i) => (i === index ? value : a)));
  };

  const addAddress = (): void => {
    setAddresses((prev) =>
      prev.length >= NOTIFICATION_RULE_MAX_CHANNELS ? prev : [...prev, ''],
    );
  };

  const removeAddress = (index: number): void => {
    setAddresses((prev) =>
      prev.length <= 1 ? prev : prev.filter((_, i) => i !== index),
    );
  };

  const buildConditions = (): NotificationRuleConditions | null => {
    if (kind === NotificationRuleKind.SCREEN_OFFLINE) {
      const value = Number(minutes);
      if (!Number.isInteger(value) || value < 1 || value > 10_080) {
        setError(t('errors.minutes'));
        return null;
      }
      return { minutes: value };
    }
    if (kind === NotificationRuleKind.STORAGE_THRESHOLD) {
      const value = Number(percent);
      if (!Number.isInteger(value) || value < 1 || value > 100) {
        setError(t('errors.percent'));
        return null;
      }
      return { percent: value };
    }
    return {};
  };

  const handleSubmit = async (): Promise<void> => {
    setError(null);

    if (trimmedAddresses.length === 0) {
      setError(t('errors.noEmail'));
      return;
    }
    const invalid = trimmedAddresses.find((a) => !EMAIL_RE.test(a));
    if (invalid !== undefined) {
      setError(t('errors.badEmail', { email: invalid }));
      return;
    }

    // The textarea's `maxLength` already clamps typing, but a paste
    // can overshoot it on some browsers. Re-check before the API call
    // so the user sees a local error instead of a server-side 400.
    if (description.length > NOTIFICATION_RULE_MAX_DESCRIPTION) {
      setError(
        t('errors.descriptionTooLong', {
          max: NOTIFICATION_RULE_MAX_DESCRIPTION,
        }),
      );
      return;
    }

    const conditions = buildConditions();
    if (conditions === null) return;

    const channels: NotificationChannel[] = trimmedAddresses.map((address) => ({
      type: 'email',
      address,
    }));

    setSubmitting(true);
    try {
      await onSubmit({
        kind,
        enabled,
        conditions,
        channels,
        // Pass the raw string — `AlertsSettingsCard` forwards it to
        // the API which trims+collapses blanks to `null`. Sending '' is
        // intentional on edit when the user wipes the textarea.
        description,
      });
      onOpenChange(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && submitting) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{isEdit ? t('editTitle') : t('createTitle')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <FormField label={t('kindLabel')} hint={t('kindHint')}>
            {(field) => (
              <Select
                id={field.id}
                value={kind}
                onChange={(e) =>
                  setKind(e.target.value as NotificationRuleKind)
                }
                disabled={submitting}
              >
                {KIND_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {tKind(option)}
                  </option>
                ))}
              </Select>
            )}
          </FormField>

          {kind === NotificationRuleKind.SCREEN_OFFLINE && (
            <FormField
              label={t('minutesLabel')}
              hint={t('minutesHint')}
            >
              {(field) => (
                <Input
                  id={field.id}
                  type="number"
                  min={1}
                  max={10_080}
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value)}
                  disabled={submitting}
                />
              )}
            </FormField>
          )}

          {kind === NotificationRuleKind.STORAGE_THRESHOLD && (
            <FormField
              label={t('percentLabel')}
              hint={t('percentHint')}
            >
              {(field) => (
                <Input
                  id={field.id}
                  type="number"
                  min={1}
                  max={100}
                  value={percent}
                  onChange={(e) => setPercent(e.target.value)}
                  disabled={submitting}
                />
              )}
            </FormField>
          )}

          {kind === NotificationRuleKind.PAIRING_CODE_EXPIRED && (
            <p className="rounded-md border border-border bg-bg-tertiary px-3 py-2 text-xs text-text-secondary">
              {t('pairingNote')}
            </p>
          )}

          <div className="space-y-1.5">
            <span className="block text-sm font-medium text-text-secondary">
              {t('emailsLabel')}
            </span>
            <p className="text-xs text-text-tertiary">{t('emailsHint')}</p>
            <div className="space-y-2">
              {addresses.map((address, index) => (
                <div key={index} className="flex items-center gap-2">
                  <Input
                    type="email"
                    inputMode="email"
                    placeholder={t('emailPlaceholder')}
                    value={address}
                    onChange={(e) => updateAddress(index, e.target.value)}
                    disabled={submitting}
                    aria-label={t('emailAriaLabel', { index: index + 1 })}
                  />
                  {addresses.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => removeAddress(index)}
                      disabled={submitting}
                      aria-label={t('removeEmail')}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
            {addresses.length < NOTIFICATION_RULE_MAX_CHANNELS && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={addAddress}
                disabled={submitting}
              >
                <Plus className="h-3.5 w-3.5" />
                {t('addEmail')}
              </Button>
            )}
          </div>

          <FormField
            label={t('descriptionLabel')}
            hint={t('descriptionHint')}
          >
            {(field) => (
              <div className="space-y-1">
                <Textarea
                  id={field.id}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t('descriptionPlaceholder')}
                  maxLength={NOTIFICATION_RULE_MAX_DESCRIPTION}
                  rows={3}
                  className="h-20"
                  disabled={submitting}
                />
                <p
                  className="text-right text-[11px] text-text-tertiary"
                  aria-live="polite"
                >
                  {t('descriptionCount', {
                    count: description.length,
                    max: NOTIFICATION_RULE_MAX_DESCRIPTION,
                  })}
                </p>
              </div>
            )}
          </FormField>

          <CheckboxField
            labelClassName="text-sm text-text-secondary"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            disabled={submitting}
          >
            {t('enabledLabel')}
          </CheckboxField>

          {error && (
            <p className="text-xs text-status-error" role="alert">
              {error}
            </p>
          )}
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
            {isEdit ? t('saveButton') : t('createButton')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
