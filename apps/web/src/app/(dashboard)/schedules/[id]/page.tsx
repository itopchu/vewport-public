'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
  OrgRole,
  type ScheduleRule,
} from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { useBreadcrumbLabel } from '@/hooks/useBreadcrumbLabel';
import { useAuthStore } from '@/stores/authStore';
import { Button } from '@/components/shared/button';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { Slider } from '@/components/shared/slider';
import { DateTimeField, isDateTimeFieldValid } from '@/components/schedules/DateTimeField';
import { RecurrenceDetailFields } from '@/components/schedules/RecurrenceDetailFields';
import { SUPPORTED_TIMEZONES } from '@/lib/organizations-api';
import { formatErrorMessage } from '@/lib/utils';
import { QueryError } from '@/components/shared/query-error';
import {
  useDeleteSchedule,
  useSchedule,
  useScheduleGroupOptions,
  useSchedulePlaylistOptions,
  useScheduleScreenOptions,
  useUpdateSchedule,
} from '@/hooks/useSchedules';

/**
 * Friendly "Repeats" ordering for the editor dropdown — ALWAYS, then the
 * increasing-cadence rules, then ONCE. Each option renders a plain-language
 * label + one-line description from `schedules.repeats.*` instead of the raw
 * enum value.
 */
const RECURRENCE_CHOICES: ReadonlyArray<ScheduleRecurrence> = [
  ScheduleRecurrence.ALWAYS,
  ScheduleRecurrence.DAILY,
  ScheduleRecurrence.WEEKLY,
  ScheduleRecurrence.MONTHLY,
  ScheduleRecurrence.ONCE,
];

/** i18n key suffix (under `schedules.repeats`) for a recurrence value. */
function repeatsKey(r: ScheduleRecurrence): string {
  switch (r) {
    case ScheduleRecurrence.ALWAYS:
      return 'always';
    case ScheduleRecurrence.DAILY:
      return 'daily';
    case ScheduleRecurrence.WEEKLY:
      return 'weekly';
    case ScheduleRecurrence.MONTHLY:
      return 'monthly';
    case ScheduleRecurrence.ONCE:
      return 'once';
  }
}

/** i18n key suffix (under `schedules.editor.contentChoice`) per content type. */
function contentChoiceKey(c: ScheduleContentType): string {
  switch (c) {
    case ScheduleContentType.PLAYLIST:
      return 'playlist';
    case ScheduleContentType.LIVESTREAM:
      return 'livestream';
    case ScheduleContentType.SLEEP:
      return 'sleep';
    default:
      return 'playlist';
  }
}

const CONTENT_CHOICES: ReadonlyArray<ScheduleContentType> = [
  ScheduleContentType.PLAYLIST,
  ScheduleContentType.LIVESTREAM,
  ScheduleContentType.SLEEP,
];

export default function ScheduleEditorPage(): JSX.Element {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params?.id;

  const t = useTranslations('schedules.editor');
  const tRepeats = useTranslations('schedules.repeats');
  const tContentType = useTranslations('schedules.contentType');
  const tTarget = useTranslations('schedules.target');
  const tCommon = useTranslations('common');

  // The form is an editable DRAFT seeded from the fetched schedule: the user
  // mutates `schedule` locally via `patch` and only persists on Save. The
  // TanStack queries below own the source-of-truth read/refetch; this local
  // state holds the in-flight edits.
  const [schedule, setSchedule] = useState<ScheduleRule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, confirmElement } = useConfirm();
  const currentRole = useAuthStore((state) =>
    state.organizations.find((org) => org.id === state.activeOrgId)?.role,
  );
  const canDelete = currentRole === OrgRole.OWNER || currentRole === OrgRole.ADMIN;

  const {
    data: fetchedSchedule,
    isLoading,
    isError,
    error: queryError,
    refetch: refetchSchedule,
  } = useSchedule(id);
  const { data: screens = [] } = useScheduleScreenOptions();
  const { data: groups = [] } = useScheduleGroupOptions();
  const { data: playlists = [] } = useSchedulePlaylistOptions();
  const updateMut = useUpdateSchedule();
  const deleteMut = useDeleteSchedule();
  const saving = updateMut.isPending;
  const loading = isLoading;

  // Seed / re-seed the editable draft whenever a fresh server row arrives
  // (initial load, refetch after save, org switch). Keyed on the entity id +
  // updatedAt so an in-flight local edit isn't clobbered on every render, only
  // when the underlying record actually changes.
  const fetchedKey = fetchedSchedule
    ? fetchedSchedule.id + ':' + fetchedSchedule.updatedAt
    : null;
  useEffect(() => {
    if (fetchedSchedule) {
      setSchedule(fetchedSchedule);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchedKey]);

  const patch = <K extends keyof ScheduleRule>(
    key: K,
    value: ScheduleRule[K],
  ): void => {
    setSchedule((s) => (s ? { ...s, [key]: value } : s));
  };

  const save = async (): Promise<void> => {
    if (!schedule || !id) return;
    // The DateTimeField popovers already render an inline invalid state +
    // hint for both the ONCE window and the day-parted clamp/time-of-day
    // pairs, but that never actually blocked Save (Phase 5, ADR 192) — gate
    // here on the exact same rule the fields render. `isOnce`/`isDayParted`
    // aren't in scope yet (computed below, after the loading/not-found
    // guards render-return), so recompute them from `schedule.recurrence`.
    const isOnceNow = schedule.recurrence === ScheduleRecurrence.ONCE;
    const isDayPartedNow =
      schedule.recurrence === ScheduleRecurrence.DAILY ||
      schedule.recurrence === ScheduleRecurrence.WEEKLY ||
      schedule.recurrence === ScheduleRecurrence.MONTHLY;
    if (
      (isOnceNow || isDayPartedNow) &&
      !isDateTimeFieldValid('datetime', schedule.endsAt, schedule.startsAt)
    ) {
      setError(t('endAfterStart'));
      return;
    }
    if (
      isDayPartedNow &&
      !isDateTimeFieldValid(
        'time',
        schedule.endTimeOfDay ?? null,
        schedule.startTimeOfDay ?? null,
      )
    ) {
      setError(t('untilAfterFrom'));
      return;
    }
    setError(null);
    try {
      // SLEEP schedules carry no content target — omit contentId so the
      // API fills its zero-UUID sentinel. PLAYLIST / LIVESTREAM send theirs.
      const isSleep = schedule.contentType === ScheduleContentType.SLEEP;
      const updated = await updateMut.mutateAsync({
        id,
        body: {
          name: schedule.name,
          targetType: schedule.targetType,
          targetId: schedule.targetId,
          contentType: schedule.contentType,
          ...(isSleep ? {} : { contentId: schedule.contentId }),
          recurrence: schedule.recurrence,
          startsAt: schedule.startsAt,
          endsAt: schedule.endsAt,
          startTimeOfDay: schedule.startTimeOfDay,
          endTimeOfDay: schedule.endTimeOfDay,
          daysOfWeek: schedule.daysOfWeek,
          // last-day-of-month and a specific day are mutually exclusive: when
          // the "last day" lift is on, send a null day so the API accepts it.
          monthlyDayOfMonth: schedule.monthlyLastDayOfMonth
            ? null
            : schedule.monthlyDayOfMonth,
          monthlyLastDayOfMonth: schedule.monthlyLastDayOfMonth,
          timezone: schedule.timezone,
          priority: schedule.priority,
        },
      });
      setSchedule(updated);
    } catch (err: unknown) {
      setError(formatErrorMessage(err));
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (!id || !canDelete) return;
    const ok = await confirm({
      title: t('deleteTitle'),
      body: t('deleteBody'),
      confirmLabel: tCommon('delete'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteMut.mutateAsync(id);
      router.push('/schedules');
    } catch (err: unknown) {
      setError(t('deleteFailed', { message: formatErrorMessage(err) }));
    }
  };

  useBreadcrumbLabel(schedule?.name);

  if (loading) {
    return (
      <div>
        <PageHeader title={t('loadingTitle')} description="" />
      </div>
    );
  }
  if (!schedule && isError) {
    return (
      <div className="space-y-4">
        <PageHeader title={t('notFoundTitle')} description="" />
        <QueryError
          testId="schedule-detail-error"
          error={queryError}
          onRetry={() => void refetchSchedule()}
        />
        <Button variant="secondary" onClick={() => router.push('/schedules')}>
          <ArrowLeft className="h-4 w-4" />
          {t('back')}
        </Button>
      </div>
    );
  }
  if (!schedule) {
    return (
      <div>
        <PageHeader title={t('notFoundTitle')} description={t('notFoundDescription')} />
        <Button variant="secondary" onClick={() => router.push('/schedules')}>
          <ArrowLeft className="h-4 w-4" />
          {t('back')}
        </Button>
      </div>
    );
  }

  const handleContentTypeChange = (next: ScheduleContentType): void => {
    setSchedule((s) => {
      if (!s) return s;
      // PLAYLIST seeds the first playlist; LIVESTREAM clears contentId so the
      // operator types a URL; SLEEP has no content target (omitted on save).
      const nextContentId =
        next === ScheduleContentType.PLAYLIST ? playlists[0]?.id ?? '' : '';
      return { ...s, contentType: next, contentId: nextContentId };
    });
  };

  const handleTargetTypeChange = (next: ScheduleTargetType): void => {
    setSchedule((s) => {
      if (!s) return s;
      const list = next === ScheduleTargetType.SCREEN_GROUP ? groups : screens;
      return { ...s, targetType: next, targetId: list[0]?.id ?? s.targetId };
    });
  };

  const isOnce = schedule.recurrence === ScheduleRecurrence.ONCE;
  const isAlways = schedule.recurrence === ScheduleRecurrence.ALWAYS;
  const isDayParted =
    schedule.recurrence === ScheduleRecurrence.DAILY ||
    schedule.recurrence === ScheduleRecurrence.WEEKLY ||
    schedule.recurrence === ScheduleRecurrence.MONTHLY;
  const isWeekly = schedule.recurrence === ScheduleRecurrence.WEEKLY;
  const isMonthly = schedule.recurrence === ScheduleRecurrence.MONTHLY;
  const isSleep = schedule.contentType === ScheduleContentType.SLEEP;
  const isLivestream =
    schedule.contentType === ScheduleContentType.LIVESTREAM;

  const targetItems =
    schedule.targetType === ScheduleTargetType.SCREEN_GROUP ? groups : screens;
  const selectedPlaylist = playlists.find((p) => p.id === schedule.contentId);

  return (
    <div>
      <PageHeader
        title={schedule.name}
        description={t('subtitle', {
          priority: schedule.priority,
          repeats: tRepeats(repeatsKey(schedule.recurrence) + 'Label'),
        })}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => router.push('/schedules')}>
              <ArrowLeft className="h-4 w-4" />
              {t('back')}
            </Button>
            <Button onClick={() => void save()} disabled={saving} data-testid="schedule-save">
              {saving ? t('saving') : tCommon('save')}
            </Button>
          </div>
        }
      />

      {isError && (
        <QueryError
          testId="schedule-refetch-error"
          error={queryError}
          onRetry={() => void refetchSchedule()}
          className="mb-4"
        />
      )}
      {error && (
        <div role="alert" data-testid="schedule-action-error" className="mb-4 rounded-md border border-status-error/30 bg-status-error/10 p-3 text-sm text-status-error">
          {error}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* ── WHEN DOES IT PLAY? ─────────────────────────────────── */}
        <section className="space-y-4 rounded-xl border border-border bg-bg-secondary p-4">
          <header>
            <h3 className="text-base font-semibold text-text-primary">
              {t('whenTitle')}
            </h3>
            <p className="text-xs text-text-tertiary">{t('whenSubtitle')}</p>
          </header>

          <label className="block text-xs text-text-secondary">
            {t('nameLabel')}
            <Input
              value={schedule.name}
              onChange={(e) => patch('name', e.target.value)}
              className="mt-1"
              data-testid="schedule-name"
            />
          </label>

          <label className="block text-xs text-text-secondary">
            {t('repeatsLabel')}
            <Select
              value={schedule.recurrence}
              onChange={(e) =>
                patch('recurrence', e.target.value as ScheduleRecurrence)
              }
              className="mt-1"
              data-testid="schedule-recurrence"
            >
              {RECURRENCE_CHOICES.map((r) => (
                <option key={r} value={r}>
                  {tRepeats(repeatsKey(r) + 'Label')}
                </option>
              ))}
            </Select>
            <span className="mt-1 block font-normal text-text-tertiary">
              {tRepeats(repeatsKey(schedule.recurrence) + 'Hint')}
            </span>
          </label>

          {isAlways && (
            <p
              className="text-xs text-text-tertiary"
              data-testid="schedule-always-note"
            >
              {t('alwaysNote')}
            </p>
          )}

          {isOnce && (
            <div className="grid gap-3 sm:grid-cols-2">
              <DateTimeField
                label={t('activeFromDate')}
                mode="datetime"
                value={schedule.startsAt}
                onChange={(next) => patch('startsAt', next)}
                testId="schedule-starts-at"
              />
              <DateTimeField
                label={t('activeUntilDate')}
                mode="datetime"
                value={schedule.endsAt}
                onChange={(next) => patch('endsAt', next)}
                min={schedule.startsAt}
                invalidHint={t('endAfterStart')}
                testId="schedule-ends-at"
              />
            </div>
          )}

          {isDayParted && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <DateTimeField
                  label={t('fromTime')}
                  mode="time"
                  value={schedule.startTimeOfDay ?? null}
                  onChange={(next) => patch('startTimeOfDay', next)}
                  testId="schedule-start-time"
                />
                <DateTimeField
                  label={t('untilTime')}
                  mode="time"
                  value={schedule.endTimeOfDay ?? null}
                  onChange={(next) => patch('endTimeOfDay', next)}
                  min={schedule.startTimeOfDay ?? null}
                  invalidHint={t('untilAfterFrom')}
                  testId="schedule-end-time"
                />
              </div>

              {/* Optional absolute clamp: even a recurring rule can be bounded
                  to a date range (e.g. a daily window only during a campaign). */}
              <div className="grid gap-3 sm:grid-cols-2">
                <DateTimeField
                  label={t('clampFromDate')}
                  mode="datetime"
                  value={schedule.startsAt}
                  onChange={(next) => patch('startsAt', next)}
                  testId="schedule-clamp-starts-at"
                />
                <DateTimeField
                  label={t('clampUntilDate')}
                  mode="datetime"
                  value={schedule.endsAt}
                  onChange={(next) => patch('endsAt', next)}
                  min={schedule.startsAt}
                  invalidHint={t('endAfterStart')}
                  testId="schedule-clamp-ends-at"
                />
              </div>
            </>
          )}

          {(isWeekly || isMonthly) && (
            <RecurrenceDetailFields
              recurrence={schedule.recurrence}
              daysOfWeek={schedule.daysOfWeek ?? []}
              monthlyDayOfMonth={schedule.monthlyDayOfMonth}
              monthlyLastDayOfMonth={schedule.monthlyLastDayOfMonth}
              onDaysOfWeekChange={(next) => patch('daysOfWeek', next)}
              onMonthlyDayOfMonthChange={(next) =>
                patch('monthlyDayOfMonth', next)
              }
              onMonthlyLastDayOfMonthChange={(next) =>
                patch('monthlyLastDayOfMonth', next)
              }
              idPrefix="schedule"
            />
          )}

          {(isDayParted || isOnce) && (
            <label className="block text-xs text-text-secondary">
              {t('timezoneLabel')}
              <Select
                value={schedule.timezone ?? ''}
                onChange={(e) =>
                  patch('timezone', e.target.value === '' ? null : e.target.value)
                }
                className="mt-1"
                data-testid="schedule-timezone"
              >
                <option value="">{t('timezoneOrgDefault')}</option>
                {SUPPORTED_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </Select>
              <span className="mt-1 block font-normal text-text-tertiary">
                {t('timezoneHint')}
              </span>
            </label>
          )}
        </section>

        {/* ── WHAT PLAYS? ────────────────────────────────────────── */}
        <section className="space-y-4 rounded-xl border border-border bg-bg-secondary p-4">
          <header>
            <h3 className="text-base font-semibold text-text-primary">
              {t('whatTitle')}
            </h3>
            <p className="text-xs text-text-tertiary">{t('whatSubtitle')}</p>
          </header>

          <div>
            <span className="block text-xs text-text-secondary">
              {t('targetTypeLabel')}
            </span>
            <div className="mt-1 flex gap-4 text-sm text-text-primary">
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="schedule-target-type"
                  checked={schedule.targetType === ScheduleTargetType.SCREEN}
                  onChange={() =>
                    handleTargetTypeChange(ScheduleTargetType.SCREEN)
                  }
                  data-testid="schedule-target-type-screen"
                />
                {tTarget('screen')}
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="schedule-target-type"
                  checked={
                    schedule.targetType === ScheduleTargetType.SCREEN_GROUP
                  }
                  onChange={() =>
                    handleTargetTypeChange(ScheduleTargetType.SCREEN_GROUP)
                  }
                  data-testid="schedule-target-type-group"
                />
                {tTarget('screenGroup')}
              </label>
            </div>
          </div>

          {schedule.targetType === ScheduleTargetType.SCREEN_GROUP &&
          groups.length === 0 ? (
            <p
              className="text-xs text-text-tertiary"
              data-testid="schedule-no-groups"
            >
              {t('noGroups')}
            </p>
          ) : (
            <label className="block text-xs text-text-secondary">
              {t('targetLabel')}
              <Select
                value={schedule.targetId}
                onChange={(e) => patch('targetId', e.target.value)}
                className="mt-1"
                data-testid="schedule-target-id"
              >
                {targetItems.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </label>
          )}

          <div>
            <span className="block text-xs text-text-secondary">
              {t('contentTypeLabel')}
            </span>
            <div className="mt-1 flex flex-wrap gap-4 text-sm text-text-primary">
              {CONTENT_CHOICES.map((c) => (
                <label key={c} className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="schedule-content-type"
                    checked={schedule.contentType === c}
                    onChange={() => handleContentTypeChange(c)}
                    data-testid={'schedule-content-type-' + c}
                  />
                  {tContentType(contentChoiceKey(c))}
                </label>
              ))}
            </div>
          </div>

          {isSleep ? (
            <p
              className="text-xs text-text-tertiary"
              data-testid="schedule-content-sleep-note"
            >
              {t('sleepNote')}
            </p>
          ) : isLivestream ? (
            <label className="block text-xs text-text-secondary">
              {t('livestreamUrlLabel')}
              <Input
                type="url"
                value={schedule.contentId}
                onChange={(e) => patch('contentId', e.target.value)}
                placeholder="https://example.com/stream.m3u8"
                className="mt-1"
                data-testid="schedule-content-livestream-url"
              />
            </label>
          ) : (
            <label className="block text-xs text-text-secondary">
              {t('playlistLabel')}
              <Select
                value={schedule.contentId}
                onChange={(e) => patch('contentId', e.target.value)}
                className="mt-1"
                data-testid="schedule-content-id"
              >
                {playlists.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
              {selectedPlaylist && (
                <div
                  className="mt-2 flex items-center justify-between gap-2 rounded-md border border-border bg-bg-primary px-3 py-2 font-normal"
                  data-testid="schedule-playlist-summary"
                >
                  <span className="min-w-0 truncate text-text-secondary">
                    {t('playlistSummary', { name: selectedPlaylist.name })}
                  </span>
                  <Link
                    href={'/playlists/' + selectedPlaylist.id}
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-accent-text transition-colors hover:text-text-primary"
                    data-testid="schedule-edit-playlist-link"
                  >
                    {t('editPlaylistTiming')}
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                </div>
              )}
            </label>
          )}

          <div className="pt-1">
            <span className="block text-xs text-text-secondary">
              {t('priorityLabel')}
            </span>
            <div className="mt-1.5">
              <Slider
                label={t('priorityLabel')}
                value={schedule.priority}
                onCommit={(v) => patch('priority', v)}
                min={0}
                max={100}
                data-testid="schedule-priority"
              />
            </div>
            <p className="mt-1 text-2xs text-text-tertiary">
              {t('priorityHint')}
            </p>
          </div>
        </section>
      </div>

      {canDelete && <div className="mt-6 border-t border-border pt-4">
        <Button
          variant="secondary"
          onClick={() => void handleDelete()}
          className="inline-flex items-center gap-2 text-status-error hover:bg-status-error/10"
          data-testid="schedule-delete"
        >
          <Trash2 className="h-3.5 w-3.5" />
          {t('deleteCta')}
        </Button>
      </div>}
      {confirmElement}
    </div>
  );
}
