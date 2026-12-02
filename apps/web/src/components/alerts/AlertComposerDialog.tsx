'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Siren } from 'lucide-react';
import {
  AlertScope,
  AlertSeverity,
  TemplateCategory,
} from '@vewport/shared-types';
import type { BroadcastAlertRequest } from '@vewport/shared-types';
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
import { Select } from '@/components/shared/select';
import { Switch } from '@/components/shared/switch';
import { Label } from '@/components/shared/label';
import { Checkbox } from '@/components/shared/checkbox';
import { cn } from '@/lib/utils';
import { listTemplates } from '@/lib/templates-api';
import { listGroups } from '@/lib/screen-groups-api';
import { useAllScreensQuery } from '@/hooks/useScreens';
import { useBroadcastAlertMutation } from '@/hooks/useAlerts';
import { useAuthStore } from '@/stores/authStore';
import { SampleBadge } from '@/components/onboarding/SampleBadge';

type ContentKind = 'template' | 'message' | 'url' | 'media';

const DURATION_PRESETS_MIN: readonly number[] = [1, 2, 5, 10, 15, 30, 60];

interface AlertComposerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Pre-select (and LOCK) the targeting scope. Used by the video-wall editor's
   * "Emergency" action to scope the takeover to THIS wall's owned screens —
   * when set, the scope segmented control is hidden and the target picker is
   * driven by `lockedScreenIds`.
   */
  lockedScope?: AlertScope;
  /**
   * The screen ids the alert targets when `lockedScope === AlertScope.SCREENS`.
   * Required (and non-empty) for a wall-scoped trigger; ignored otherwise.
   */
  lockedScreenIds?: string[];
  /** Human label for the locked target (e.g. the wall name), shown as a hint. */
  lockedTargetLabel?: string;
}

/**
 * P2 — Emergency Alert composer. Picks a scope (all / groups / specific
 * screens), the content (an alert template, a typed message, or an external
 * URL), a duration, and whether to auto-restore. On submit it fires
 * `POST /v1/alerts/broadcast`, which takes over every targeted screen at
 * resolver priority 0 and (when auto-restore is on) schedules the restore.
 *
 * Available on every plan tier — the action is never plan-gated.
 */
export function AlertComposerDialog({
  open,
  onOpenChange,
  lockedScope,
  lockedScreenIds,
  lockedTargetLabel,
}: AlertComposerDialogProps): JSX.Element {
  const t = useTranslations('alerts');
  const orgId = useAuthStore((s) => s.activeOrgId);
  const broadcast = useBroadcastAlertMutation();

  // When the host locks the scope (e.g. the video-wall "Emergency" action),
  // the operator only picks CONTENT — the target is fixed to the host's screens.
  const scopeLocked = lockedScope !== undefined;

  const [scope, setScope] = useState<AlertScope>(lockedScope ?? AlertScope.ALL);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [screenIds, setScreenIds] = useState<string[]>([]);
  const [contentKind, setContentKind] = useState<ContentKind>('message');
  const [templateId, setTemplateId] = useState<string>('');
  const [message, setMessage] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const [severity, setSeverity] = useState<AlertSeverity>(AlertSeverity.WARNING);
  const [url, setUrl] = useState<string>('');
  const [mediaUrl, setMediaUrl] = useState<string>('');
  const [withSound, setWithSound] = useState<boolean>(false);
  const [durationMin, setDurationMin] = useState<number>(5);
  const [autoRestore, setAutoRestore] = useState<boolean>(true);
  const [formError, setFormError] = useState<string | null>(null);

  const groupsQuery = useQuery({
    queryKey: ['alerts', orgId, 'compose-groups'],
    queryFn: listGroups,
    enabled: open && !!orgId,
    staleTime: 30_000,
  });
  const templatesQuery = useQuery({
    queryKey: ['alerts', orgId, 'compose-templates'],
    queryFn: () => listTemplates({ category: TemplateCategory.EMERGENCY }),
    enabled: open && !!orgId && contentKind === 'template',
    staleTime: 60_000,
  });
  // Emergency targeting needs the full pickable screen list (all scopes).
  const screensQuery = useAllScreensQuery();

  // ADR 171 — sample screens are valid broadcast targets, so the full org
  // screen list is pickable (they render with the Sample badge in the picker).
  const targetableScreens = useMemo(
    () => screensQuery.data ?? [],
    [screensQuery.data],
  );

  function reset(): void {
    setScope(lockedScope ?? AlertScope.ALL);
    setGroupIds([]);
    setScreenIds([]);
    setContentKind('message');
    setTemplateId('');
    setMessage('');
    setTitle('');
    setSeverity(AlertSeverity.WARNING);
    setUrl('');
    setMediaUrl('');
    setWithSound(false);
    setDurationMin(5);
    setAutoRestore(true);
    setFormError(null);
  }

  function toggle(list: string[], id: string): string[] {
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  }

  function isHttpUrl(value: string): boolean {
    try {
      const parsed = new URL(value.trim());
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function validate(): string | null {
    if (scopeLocked) {
      if (
        scope === AlertScope.SCREENS &&
        (lockedScreenIds?.length ?? 0) === 0
      ) {
        return t('errors.noTarget');
      }
    } else {
      // ALL scope with a LOADED-and-empty screen list can never reach anyone —
      // block client-side. While the query is loading/errored we fail open
      // (the server's 400 on an empty org remains the backstop).
      if (
        scope === AlertScope.ALL &&
        screensQuery.isSuccess &&
        targetableScreens.length === 0
      ) {
        return t('composer.scope.noScreensInWorkspace');
      }
      if (scope === AlertScope.GROUPS && groupIds.length === 0) {
        return t('errors.noTarget');
      }
      if (scope === AlertScope.SCREENS && screenIds.length === 0) {
        return t('errors.noTarget');
      }
    }
    if (contentKind === 'template' && !templateId) return t('errors.noContent');
    if (contentKind === 'message' && message.trim().length === 0) {
      return t('errors.noContent');
    }
    if (contentKind === 'url') {
      if (url.trim().length === 0) return t('errors.noContent');
      if (!isHttpUrl(url)) return t('errors.invalidUrl');
    }
    if (contentKind === 'media') {
      if (mediaUrl.trim().length === 0) return t('errors.noContent');
      if (!isHttpUrl(mediaUrl)) return t('errors.invalidUrl');
    }
    return null;
  }

  function handleSubmit(): void {
    const err = validate();
    if (err) {
      setFormError(err);
      return;
    }
    setFormError(null);

    const payload: BroadcastAlertRequest = {
      scope,
      durationSec: durationMin * 60,
      autoRestore,
    };
    if (scope === AlertScope.GROUPS) payload.target = groupIds;
    if (scope === AlertScope.SCREENS) {
      payload.target = scopeLocked ? (lockedScreenIds ?? []) : screenIds;
    }
    // Exactly one content per broadcast (the server's assertExactlyOneContent
    // guard rejects more than one) — set only the active content kind's field.
    if (contentKind === 'template') {
      payload.templateId = templateId;
    } else if (contentKind === 'url') {
      payload.url = url.trim();
    } else if (contentKind === 'media') {
      payload.mediaUrl = mediaUrl.trim();
      payload.withSound = withSound;
    } else {
      payload.message = message.trim();
      if (title.trim().length > 0) payload.title = title.trim();
      payload.severity = severity;
    }

    broadcast.mutate(payload, {
      onSuccess: () => {
        reset();
        onOpenChange(false);
      },
    });
  }

  const scopeOptions: Array<{ value: AlertScope; label: string }> = [
    { value: AlertScope.ALL, label: t('composer.scope.all') },
    { value: AlertScope.GROUPS, label: t('composer.scope.groups') },
    { value: AlertScope.SCREENS, label: t('composer.scope.screens') },
  ];
  const contentOptions: Array<{ value: ContentKind; label: string }> = [
    { value: 'message', label: t('composer.content.message') },
    { value: 'template', label: t('composer.content.template') },
    { value: 'url', label: t('composer.content.url') },
    { value: 'media', label: t('composer.content.media') },
  ];

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setFormError(null); onOpenChange(o); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Siren className="h-5 w-5 text-[color:var(--danger)]" aria-hidden />
            {t('composer.title')}
          </DialogTitle>
          <DialogDescription>{t('composer.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          {/* Scope */}
          <section className="space-y-2">
            <Label>{t('composer.scope.label')}</Label>
            {scopeLocked ? (
              <p className="rounded-md border border-border bg-bg-tertiary px-3 py-2 text-sm text-text-secondary">
                {t('composer.scope.lockedHint', {
                  target: lockedTargetLabel ?? '',
                  count: lockedScreenIds?.length ?? 0,
                })}
              </p>
            ) : (
              <Segmented
                options={scopeOptions}
                value={scope}
                onChange={(v) => setScope(v)}
              />
            )}
            {!scopeLocked && scope === AlertScope.ALL && (
              <p className="text-xs text-text-secondary">
                {t('composer.scope.allHint')}
              </p>
            )}
            {!scopeLocked && scope === AlertScope.GROUPS && (
              <PickList
                emptyLabel={t('composer.scope.noGroups')}
                selectedLabel={t('composer.scope.selected', {
                  count: groupIds.length,
                })}
                items={(groupsQuery.data ?? []).map((g) => ({
                  id: g.id,
                  label: g.name,
                  hint: t('composer.scope.groupScreens', {
                    count: g.screenCount,
                  }),
                }))}
                selected={groupIds}
                onToggle={(id) => setGroupIds((l) => toggle(l, id))}
              />
            )}
            {!scopeLocked && scope === AlertScope.SCREENS && (
              <PickList
                emptyLabel={t('composer.scope.noScreens')}
                selectedLabel={t('composer.scope.selected', {
                  count: screenIds.length,
                })}
                items={targetableScreens.map((s) => ({
                  id: s.id,
                  label: s.name,
                  hint: s.status,
                  sample: s.isSample,
                }))}
                selected={screenIds}
                onToggle={(id) => setScreenIds((l) => toggle(l, id))}
              />
            )}
          </section>

          {/* Content */}
          <section className="space-y-2">
            <Label>{t('composer.content.label')}</Label>
            <Segmented
              options={contentOptions}
              value={contentKind}
              onChange={(v) => setContentKind(v)}
            />

            {contentKind === 'message' && (
              <div className="space-y-3">
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t('composer.content.titlePlaceholder')}
                  maxLength={200}
                />
                <Textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder={t('composer.content.messagePlaceholder')}
                  rows={3}
                  maxLength={600}
                />
                <div className="space-y-1">
                  <Label htmlFor="alert-severity">
                    {t('composer.content.severity')}
                  </Label>
                  <Select
                    id="alert-severity"
                    value={severity}
                    onChange={(e) => setSeverity(e.target.value as AlertSeverity)}
                  >
                    <option value={AlertSeverity.INFO}>
                      {t('composer.content.severityInfo')}
                    </option>
                    <option value={AlertSeverity.WARNING}>
                      {t('composer.content.severityWarning')}
                    </option>
                    <option value={AlertSeverity.CRITICAL}>
                      {t('composer.content.severityCritical')}
                    </option>
                  </Select>
                </div>
              </div>
            )}

            {contentKind === 'template' && (
              <Select
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
                aria-label={t('composer.content.template')}
              >
                <option value="">
                  {t('composer.content.templatePlaceholder')}
                </option>
                {(templatesQuery.data?.data ?? []).map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </option>
                ))}
              </Select>
            )}

            {contentKind === 'url' && (
              <Input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={t('composer.content.urlPlaceholder')}
                maxLength={2048}
              />
            )}

            {contentKind === 'media' && (
              <div className="space-y-3">
                <Input
                  type="url"
                  value={mediaUrl}
                  onChange={(e) => setMediaUrl(e.target.value)}
                  placeholder={t('composer.content.mediaUrlPlaceholder')}
                  maxLength={2048}
                  aria-label={t('composer.content.media')}
                />
                <div className="flex items-center gap-2">
                  <Switch
                    id="alert-with-sound"
                    checked={withSound}
                    onCheckedChange={setWithSound}
                  />
                  <Label
                    htmlFor="alert-with-sound"
                    className="cursor-pointer"
                  >
                    {t('composer.content.withSound')}
                  </Label>
                </div>
                <p className="text-xs text-text-secondary">
                  {t('composer.content.mediaHint')}
                </p>
              </div>
            )}
          </section>

          {/* Duration + auto-restore */}
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="alert-duration">
                {t('composer.duration.label')}
              </Label>
              <Select
                id="alert-duration"
                value={String(durationMin)}
                onChange={(e) => setDurationMin(Number(e.target.value))}
              >
                {DURATION_PRESETS_MIN.map((m) => (
                  <option key={m} value={m}>
                    {t('composer.duration.minutes', { count: m })}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-col justify-end">
              <div className="flex items-center gap-2">
                <Switch
                  id="alert-auto-restore"
                  checked={autoRestore}
                  onCheckedChange={setAutoRestore}
                />
                <Label htmlFor="alert-auto-restore" className="cursor-pointer">
                  {t('composer.duration.autoRestore')}
                </Label>
              </div>
              <p className="mt-1 text-xs text-text-secondary">
                {autoRestore
                  ? t('composer.duration.autoRestoreOnHint')
                  : t('composer.duration.autoRestoreOffHint')}
              </p>
            </div>
          </section>

          {formError && (
            <p
              role="alert"
              className="rounded-md border border-[color:color-mix(in_oklch,var(--danger)_40%,transparent)] bg-[color:color-mix(in_oklch,var(--danger)_12%,transparent)] px-3 py-2 text-sm text-[color:var(--tone-error-fg)]"
            >
              {formError}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={broadcast.isPending}
          >
            {t('composer.cancel')}
          </Button>
          <Button
            variant="danger"
            onClick={handleSubmit}
            disabled={broadcast.isPending}
          >
            <Siren className="h-4 w-4" aria-hidden />
            {broadcast.isPending
              ? t('composer.submitting')
              : t('composer.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface SegmentedProps<T extends string> {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}

/** A small segmented control built from the shared Button (token-compliant). */
function Segmented<T extends string>({
  options,
  value,
  onChange,
}: SegmentedProps<T>): JSX.Element {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup">
      {options.map((opt) => (
        <Button
          key={opt.value}
          type="button"
          size="sm"
          variant={value === opt.value ? 'primary' : 'secondary'}
          role="radio"
          aria-checked={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </Button>
      ))}
    </div>
  );
}

interface PickListProps {
  items: Array<{ id: string; label: string; hint?: string; sample?: boolean }>;
  selected: string[];
  onToggle: (id: string) => void;
  emptyLabel: string;
  selectedLabel: string;
}

/** Checkbox list for the groups / screens target picker. */
function PickList({
  items,
  selected,
  onToggle,
  emptyLabel,
  selectedLabel,
}: PickListProps): JSX.Element {
  if (items.length === 0) {
    return <p className="text-sm text-text-secondary">{emptyLabel}</p>;
  }
  return (
    <div className="space-y-1.5">
      <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border bg-bg-tertiary p-2">
        {items.map((item) => {
          const checked = selected.includes(item.id);
          return (
            <label
              key={item.id}
              className={cn(
                'flex cursor-pointer items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-sm',
                'hover:bg-bg-secondary',
                // Touch floor on the row (MOBILE.md §3) — the label is the
                // target, not the 16px box. See `shared/checkbox.tsx`.
                'max-lg:min-h-11',
              )}
            >
              <span className="flex items-center gap-2">
                <Checkbox
                  checked={checked}
                  onChange={() => onToggle(item.id)}
                />
                <span className="text-text-primary">{item.label}</span>
                {item.sample && <SampleBadge hideIcon className="shrink-0" />}
              </span>
              {item.hint && (
                <span className="text-xs text-text-secondary">{item.hint}</span>
              )}
            </label>
          );
        })}
      </div>
      <p className="text-xs text-text-secondary">{selectedLabel}</p>
    </div>
  );
}
