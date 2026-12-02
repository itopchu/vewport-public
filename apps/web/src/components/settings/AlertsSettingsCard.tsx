'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { notify } from '@/lib/notify';
import { Bell, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  NotificationRuleKind,
  type NotificationRule,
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
import { useConfirm } from '@/components/shared/confirm-dialog';
import {
  useAlertRulesList,
  useCreateAlertRule,
  useDeleteAlertRule,
  useUpdateAlertRule,
} from '@/hooks/useAlertRules';
import { formatErrorMessage } from '@/lib/utils';
import {
  AlertRuleDialog,
  type AlertRuleDraft,
} from '@/components/settings/AlertRuleDialog';

/**
 * Settings → Alerts section.
 *
 * Lists an organization's notification rules, offers one-click preset
 * rules for the two most common cases, and opens {@link AlertRuleDialog}
 * for a fully custom rule. Each rule can be edited, toggled, or deleted.
 *
 * Rules proactively email someone when a screen goes offline or storage
 * crosses a threshold — so a screen dropping at 8pm is an inbox alert,
 * not a 9am phone call.
 */

/** A one-click preset — a fully-formed draft the user can create as-is. */
interface AlertPreset {
  id: string;
  draft: AlertRuleDraft;
}

export function AlertsSettingsCard(): JSX.Element {
  const t = useTranslations('settings.alerts');
  const tKind = useTranslations('settings.alerts.kind');
  const tPreset = useTranslations('settings.alerts.presets');
  const tToast = useTranslations('settings.alerts.toasts');
  const tCommon = useTranslations('common');

  const { confirm, confirmElement } = useConfirm();

  // Genuine UI state stays local; the rule collection itself is now owned
  // by TanStack Query (keyed on the active org so an org switch refetches).
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<NotificationRule | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // A preset feeds an initial draft into the dialog (which otherwise
  // builds its own defaults). Kept in state so the dialog hydrates from
  // it on open.
  const [presetDraft, setPresetDraft] = useState<AlertRuleDraft | null>(null);

  const {
    data: rulesData,
    isLoading: loading,
    isError,
    error: queryError,
    refetch: refetchRules,
  } = useAlertRulesList();
  const rules = useMemo<NotificationRule[]>(
    () => rulesData ?? [],
    [rulesData],
  );
  const error = isError ? formatErrorMessage(queryError, tCommon('unexpectedError')) : null;

  // Preserve the pre-migration load-failure toast (the inline Alert below
  // already covers the persistent state). Fires once per distinct error
  // message so a refetch surfacing the same failure does not spam toasts.
  const lastToastedErrorRef = useRef<string | null>(null);
  useEffect(() => {
    if (error === null) {
      lastToastedErrorRef.current = null;
      return;
    }
    if (lastToastedErrorRef.current === error) return;
    lastToastedErrorRef.current = error;
    notify.error(tToast('loadFailed', { message: error }));
  }, [error, tToast]);

  const createMut = useCreateAlertRule();
  const updateMut = useUpdateAlertRule();
  const deleteMut = useDeleteAlertRule();

  /** Describes a rule's condition in one short, locale-aware line. */
  const describeRule = (rule: NotificationRule): string => {
    const conds = rule.conditions as { minutes?: number; percent?: number };
    switch (rule.kind) {
      case NotificationRuleKind.SCREEN_OFFLINE:
        return t('summary.screenOffline', { minutes: conds.minutes ?? 0 });
      case NotificationRuleKind.STORAGE_THRESHOLD:
        return t('summary.storageThreshold', { percent: conds.percent ?? 0 });
      case NotificationRuleKind.PAIRING_CODE_EXPIRED:
        return t('summary.pairingCodeExpired');
      default:
        return '';
    }
  };

  /** Email recipients of a rule, comma-joined. */
  const describeChannels = (rule: NotificationRule): string =>
    rule.channels
      .filter((c) => c.type === 'email')
      .map((c) => c.address)
      .join(', ');

  const presets: readonly AlertPreset[] = [
    {
      id: 'screen-offline-15',
      draft: {
        kind: NotificationRuleKind.SCREEN_OFFLINE,
        enabled: true,
        conditions: { minutes: 15 },
        channels: [],
        description: '',
      },
    },
    {
      id: 'storage-90',
      draft: {
        kind: NotificationRuleKind.STORAGE_THRESHOLD,
        enabled: true,
        conditions: { percent: 90 },
        channels: [],
        description: '',
      },
    },
  ];

  const handleCreatePreset = (preset: AlertPreset): void => {
    // Presets ship with no channels — open the editor pre-filled so the
    // user supplies the email address before the rule is saved.
    setEditTarget(null);
    setPresetDraft(preset.draft);
    setDialogOpen(true);
  };

  const handleSubmit = async (draft: AlertRuleDraft): Promise<void> => {
    // Errors propagate to the dialog (it keeps the form open + surfaces
    // the message), so this handler intentionally does not catch — it
    // mirrors the pre-migration contract.
    if (editTarget) {
      await updateMut.mutateAsync({
        id: editTarget.id,
        input: {
          kind: draft.kind,
          enabled: draft.enabled,
          conditions: draft.conditions,
          channels: draft.channels,
          description: draft.description,
        },
      });
      notify.success(tToast('updated'));
    } else {
      await createMut.mutateAsync({
        kind: draft.kind,
        enabled: draft.enabled,
        conditions: draft.conditions,
        channels: draft.channels,
        description: draft.description,
      });
      notify.success(tToast('created'));
    }
    setPresetDraft(null);
  };

  const handleToggle = async (rule: NotificationRule): Promise<void> => {
    setBusyId(rule.id);
    try {
      const updated = await updateMut.mutateAsync({
        id: rule.id,
        input: { enabled: !rule.enabled },
      });
      notify.success(
        updated.enabled ? tToast('enabled') : tToast('disabled'),
      );
    } catch (err: unknown) {
      notify.error(tToast('toggleFailed', { message: formatErrorMessage(err, tCommon('unexpectedError')) }));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (rule: NotificationRule): Promise<void> => {
    const confirmed = await confirm({
      title: t('deleteDialog.title'),
      body: t('deleteDialog.body'),
      confirmLabel: t('deleteDialog.confirm'),
      destructive: true,
    });
    if (!confirmed) return;
    setBusyId(rule.id);
    try {
      await deleteMut.mutateAsync(rule.id);
      notify.success(tToast('deleted'));
    } catch (err: unknown) {
      notify.error(tToast('deleteFailed', { message: formatErrorMessage(err, tCommon('unexpectedError')) }));
    } finally {
      setBusyId(null);
    }
  };

  const openCreate = (): void => {
    setEditTarget(null);
    setPresetDraft(null);
    setDialogOpen(true);
  };

  const openEdit = (rule: NotificationRule): void => {
    setEditTarget(rule);
    setPresetDraft(null);
    setDialogOpen(true);
  };

  // The rule the dialog hydrates from: the edit target when editing, a
  // synthetic preset-prefill rule when a preset was clicked, else null
  // for a blank create. Memoised so the synthetic object keeps a stable
  // reference — the dialog's hydration effect keys on it and must not
  // re-run (and wipe the form) on every parent render.
  const dialogRule = useMemo<NotificationRule | null>(
    () => editTarget ?? presetDraftAsRule(presetDraft),
    [editTarget, presetDraft],
  );

  return (
    <Card data-testid="alerts-settings-card">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <Bell className="mt-0.5 h-6 w-6 shrink-0 text-[var(--accent)]" />
            <div>
              <CardTitle>{t('title')}</CardTitle>
              <CardDescription>{t('description')}</CardDescription>
            </div>
          </div>
          <Button size="sm" onClick={openCreate}>
            <Plus className="h-4 w-4" />
            {t('createRule')}
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-6">
        {/* One-click presets */}
        <div>
          <h3 className="mb-2 text-sm font-medium text-text-secondary">
            {tPreset('heading')}
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {presets.map((preset) => (
              <div
                key={preset.id}
                className="flex items-center justify-between gap-3 rounded-md border border-border bg-bg-tertiary p-3"
              >
                <p className="text-sm text-text-secondary">
                  {tPreset(preset.id)}
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => handleCreatePreset(preset)}
                >
                  {tPreset('add')}
                </Button>
              </div>
            ))}
          </div>
        </div>

        {/* Existing rules */}
        {isError && !loading && (
          <QueryError
            testId="alerts-settings-error"
            message={t('loadErrorTitle')}
            error={queryError}
            onRetry={() => void refetchRules()}
          />
        )}

        {loading ? (
          <div className="py-10">
            <LoadingSpinner label={t('loading')} />
          </div>
        ) : rules.length === 0 ? (
          <div className="rounded-md border border-dashed border-border px-4 py-10 text-center">
            <p className="text-sm text-text-secondary">{t('empty')}</p>
          </div>
        ) : (
          <ul className="space-y-3" data-testid="alert-rules-list">
            {rules.map((rule) => (
              <li
                key={rule.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border p-4"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-text-primary">
                      {tKind(rule.kind)}
                    </span>
                    {rule.enabled ? (
                      <Badge tone="success" size="sm">
                        {t('status.enabled')}
                      </Badge>
                    ) : (
                      <Badge tone="neutral" size="sm">
                        {t('status.disabled')}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-text-secondary">
                    {describeRule(rule)}
                  </p>
                  {rule.description && (
                    // Operator-authored note. Multi-line preserved
                    // (whitespace-pre-line) so a paragraph of context
                    // reads as written; wrapped + width-bounded so a
                    // long description does not push the action
                    // buttons off the row.
                    <p
                      className="mt-1 max-w-prose whitespace-pre-line text-xs text-text-secondary"
                      data-testid="alert-rule-description"
                    >
                      {rule.description}
                    </p>
                  )}
                  <p className="mt-0.5 truncate text-xs text-text-tertiary">
                    {t('recipientsLabel', {
                      emails: describeChannels(rule),
                    })}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleToggle(rule)}
                    disabled={busyId === rule.id}
                  >
                    {rule.enabled ? t('disable') : t('enable')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openEdit(rule)}
                    disabled={busyId === rule.id}
                    aria-label={t('editRule')}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleDelete(rule)}
                    disabled={busyId === rule.id}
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

      <AlertRuleDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) {
            setEditTarget(null);
            setPresetDraft(null);
          }
        }}
        rule={dialogRule}
        onSubmit={handleSubmit}
      />
      {confirmElement}
    </Card>
  );
}

/**
 * Adapts a preset {@link AlertRuleDraft} into the partial
 * {@link NotificationRule} shape `AlertRuleDialog` hydrates from. The
 * synthetic id/timestamps are never persisted — the dialog reads only
 * `kind`, `enabled`, `conditions`, and `channels`, and `handleSubmit`
 * routes through the *create* path because `editTarget` is null.
 */
function presetDraftAsRule(
  draft: AlertRuleDraft | null,
): NotificationRule | null {
  if (draft === null) return null;
  return {
    id: '',
    organizationId: '',
    kind: draft.kind,
    enabled: draft.enabled,
    conditions: draft.conditions,
    channels: draft.channels,
    description: draft.description.length > 0 ? draft.description : null,
    createdAt: '',
    updatedAt: '',
  };
}
