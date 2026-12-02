'use client';

import { useEffect, useMemo, type ChangeEvent } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import { Sliders } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { ScreenOrientation } from '@vewport/shared-types';
import type { Screen } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { Switch } from '@/components/shared/switch';
import { FormField } from '@/components/shared/form-field';
import { CollapsibleSection } from '@/components/shared/collapsible-section';
import { useScreenDetail } from '@/components/screens/ScreenDetailProvider';
import { RatioPresetRadioGroup } from '@/components/screens/RatioPresetRadioGroup';
import { useRatioBoundResolution } from '@/components/screens/useRatioBoundResolution';
import { updateScreen, type UpdateScreenPayload } from '@/lib/screens-api';
import { useScreensStore } from '@/stores/screensStore';
import { aspectLabel } from '@/lib/aspect-ratio';
import { useErrorMessage } from '@/hooks/useErrorMessage';

/**
 * Fields this card owns. Resolution and orientation move together — the ratio
 * hook rewrites height (and orientation) whenever width changes under a
 * preset — so they cannot be split across sub-pages without breaking the
 * derive. `forceFullscreen` rides along because it is a player-display
 * behavior and the existing test asserts the display section CONTAINS its
 * switch.
 */
interface DisplayValues {
  orientation: ScreenOrientation;
  resolutionW: number;
  resolutionH: number;
  forceFullscreen: boolean;
}

function defaultsFor(screen: Screen): DisplayValues {
  return {
    orientation: screen.orientation,
    resolutionW: screen.resolutionW,
    resolutionH: screen.resolutionH,
    // Optional on the wire for back-compat with payloads minted before the
    // column existed; an absent value reads as off.
    forceFullscreen: screen.forceFullscreen ?? false,
  };
}

/**
 * Display settings — `/screens/<slug>/settings/display`.
 *
 * Aspect-ratio preset, resolution, orientation, and force-fullscreen. One
 * endpoint (`updateScreen`) and no URL rewrite — this form cannot change the
 * slug, so the address bar is never touched here.
 */
export function ScreenDisplaySettingsCard(): JSX.Element {
  const t = useTranslations('screens');
  const getErrorMessage = useErrorMessage();
  const { screen } = useScreenDetail();

  const schema = useMemo(
    () =>
      z.object({
        orientation: z.nativeEnum(ScreenOrientation),
        resolutionW: z.coerce.number().int().min(320).max(7680),
        resolutionH: z.coerce.number().int().min(240).max(4320),
        forceFullscreen: z.boolean(),
      }),
    [],
  );

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    formState: { errors, isSubmitting, isDirty, dirtyFields },
  } = useForm<z.input<typeof schema>, unknown, DisplayValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: defaultsFor(screen),
  });

  // Re-seed when the SERVER's copy of the fields this card owns changes.
  // Keyed on those VALUES, never on the `screen` object identity: `patchStatus`
  // / `patchPlaylist` (screensStore) return a fresh `{...existing, …}` object on
  // every `screen:status` socket event, and the dashboard socket is live
  // app-wide. An identity key therefore fires this reset each time a paired
  // player's heartbeat advances `lastSeenAt` — silently discarding a
  // half-entered resolution and greying Save back out mid-edit. Same reasoning
  // (and same shape) as ScreenGeneralSettingsCard.
  //
  // Every dep here is a value the reset actually writes, which is what keeps
  // this in step with the ratio preset: the hook derives its preset from the
  // LIVE form values (see below), so a reset that moves a value re-derives the
  // preset with it, and a reset that moves nothing leaves both untouched. Do
  // not re-add a bare `screen` — it reintroduces resets that move no value.
  useEffect(() => {
    reset(defaultsFor(screen));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    reset,
    screen.id,
    screen.resolutionW,
    screen.resolutionH,
    screen.orientation,
    screen.forceFullscreen,
  ]);

  const watchedW = Number(watch('resolutionW')) || 0;
  const watchedH = Number(watch('resolutionH')) || 0;
  const watchedOrientation = watch('orientation');

  // Seed the ratio hook from the LIVE form values, never from `screen`.
  //
  // The hook keeps a SECOND copy of this card's state — the lit ratio chip, and
  // with it whether Height is editable and orientation renders as a select or a
  // paragraph — and re-derives it whenever this tuple changes. Feeding it the
  // form makes that copy a pure function of what is on screen, so the two can
  // only ever agree. Seeded from `screen` instead, agreement depended on the
  // reset effect above and the hook's own effect firing on the same triggers,
  // which is a coupling nothing enforces: any reset that moved a value the hook
  // wasn't watching left a lit 9:16 chip sitting above a read-only "Landscape"
  // label with Height still `disabled` — no editable control, no way back
  // except re-picking a preset. Deriving from the form makes that unreachable
  // rather than merely avoided, which is why the dep list above can be reasoned
  // about locally instead of having to mirror this call.
  //
  // The `|| screen.*` fallbacks matter: a number input reads back '' mid-edit
  // while the operator clears it to retype, and a zero-width tuple detects as
  // Custom, which would unlock Height and drop the preset between keystrokes.
  const ratio = useRatioBoundResolution({
    initialW: watchedW || screen.resolutionW,
    initialH: watchedH || screen.resolutionH,
    initialOrientation: watchedOrientation,
    onChange: ({ resolutionW, resolutionH, orientation }) => {
      setValue('resolutionW', resolutionW, { shouldDirty: true, shouldValidate: true });
      setValue('resolutionH', resolutionH, { shouldDirty: true, shouldValidate: true });
      setValue('orientation', orientation, { shouldDirty: true, shouldValidate: true });
    },
  });

  // Width is the operator's reference; height auto-derives via the hook
  // whenever a non-custom ratio preset is active.
  const widthRegister = register('resolutionW');
  const handleWidthChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const next = Number(event.target.value) || 0;
    // A cleared or zero width has no meaningful derived height: the hook would
    // clamp `round(0 * h/w)` up to its 240px floor and write that into the
    // form, which — now that the preset is derived from the form — reads as a
    // brand-new aspect shape and silently drops the operator to Custom
    // mid-keystroke. Wait for a real width; the raw input is still registered
    // below, so the field stays exactly what was typed and zod reports the
    // min(320) violation on submit.
    if (next > 0) ratio.changeWidth(next);
    void widthRegister.onChange(event);
  };

  const onSubmit = async (values: DisplayValues): Promise<void> => {
    // Only mutate what the user actually touched — a ratio-preset pick dirties
    // width, height and orientation together, but an untouched
    // force-fullscreen must not be re-sent.
    try {
      const baseChanges: Pick<
        UpdateScreenPayload,
        'orientation' | 'resolutionW' | 'resolutionH' | 'forceFullscreen'
      > = {};
      if (dirtyFields.orientation) baseChanges.orientation = values.orientation;
      if (dirtyFields.resolutionW) baseChanges.resolutionW = values.resolutionW;
      if (dirtyFields.resolutionH) baseChanges.resolutionH = values.resolutionH;
      if (dirtyFields.forceFullscreen) baseChanges.forceFullscreen = values.forceFullscreen;

      let effective: Screen = screen;
      if (Object.keys(baseChanges).length > 0) {
        effective = await updateScreen(screen.id, baseChanges);
        useScreensStore.getState().upsertScreen(effective);
      }

      notify.success(t('detail.toast.settingsSaved'));
      reset(defaultsFor(effective));
    } catch (err: unknown) {
      notify.error(t('detail.toast.saveFailed', { reason: getErrorMessage(err) }));
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {/* Display & orientation. Everything ratio-adjacent stays in this ONE
          section — an existing regression test asserts that
          `settings-section-display` contains `screen-force-fullscreen-switch`,
          and splitting them across sections (or sub-pages) would break it
          even though both testids would still exist somewhere. */}
      <CollapsibleSection
        title={t('detail.settings.sections.display')}
        icon={Sliders}
        description={t('detail.settings.display.description')}
        defaultOpen
        testId="settings-section-display"
      >
        <div className="space-y-4">
          {/* Deliberately NOT a `FormField` — that always emits a
              `<Label htmlFor>` for a single control, and a radiogroup has no
              one element to point at, so the `for` dangled at nothing (dead
              click target, and axe/HTML validators flag it). The group names
              itself with `aria-label` off the same message key, so this is a
              plain visual heading; the markup matches the read-only
              orientation label below. */}
          <div className="space-y-1.5">
            <span className="block text-sm font-medium text-text-secondary">
              {t('detail.settings.display.ratioLabel')}
            </span>
            <RatioPresetRadioGroup
              active={ratio.preset}
              onPick={(id) => ratio.pickPreset(id, watchedW || screen.resolutionW)}
            />
          </div>

          {/* Orientation derives from the ratio preset — read-only text while
              a preset is active; editable only under Custom (matching the
              hook: presets always push their own orientation on pick). */}
          {ratio.isCustom ? (
            <FormField label={t('detail.settings.field.orientation.label')}>
              {(p) => (
                <Select
                  {...p}
                  {...register('orientation')}
                  data-testid="screen-orientation-select"
                >
                  <option value={ScreenOrientation.LANDSCAPE}>
                    {t('detail.orientation.landscape')}
                  </option>
                  <option value={ScreenOrientation.PORTRAIT}>
                    {t('detail.orientation.portrait')}
                  </option>
                </Select>
              )}
            </FormField>
          ) : (
            <div className="space-y-1.5">
              <span className="block text-sm font-medium text-text-secondary">
                {t('detail.settings.field.orientation.label')}
              </span>
              <p
                className="text-sm text-text-primary"
                data-testid="screen-orientation-readonly"
              >
                {t(
                  `detail.orientation.${
                    watchedOrientation === ScreenOrientation.PORTRAIT
                      ? 'portrait'
                      : 'landscape'
                  }`,
                )}
              </p>
              <p className="text-xs text-text-tertiary">
                {t('detail.settings.field.orientation.presetHint')}
              </p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <FormField
              label={t('detail.settings.field.width.label')}
              error={errors.resolutionW?.message}
              hint={t('detail.settings.field.width.hint')}
            >
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={320}
                  max={7680}
                  {...widthRegister}
                  onChange={handleWidthChange}
                />
              )}
            </FormField>
            <FormField
              label={t('detail.settings.field.height.label')}
              error={errors.resolutionH?.message}
              hint={ratio.isCustom ? undefined : t('detail.settings.field.height.autoHint')}
            >
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={240}
                  max={4320}
                  disabled={!ratio.isCustom}
                  {...register('resolutionH')}
                />
              )}
            </FormField>
          </div>

          {/* `t.rich`, not `t` — the message carries literal <b> tags and a
              plain lookup would render them as visible text. */}
          <p className="text-xs text-text-tertiary" data-testid="screen-aspect-hint">
            {t.rich('detail.settings.aspectHint', {
              ratio: aspectLabel(watchedW, watchedH),
              b: (chunks) => (
                <strong className="font-medium text-text-secondary">{chunks}</strong>
              ),
            })}
          </p>

          {/* Force fullscreen (auto) — per-screen player behavior. Saved via
              the normal dirty-gated Save flow like every other Settings
              field; the API pushes config:updated so a connected player
              picks it up live. */}
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <label
                htmlFor="screen-force-fullscreen"
                className="block text-sm font-medium text-text-secondary"
              >
                {t('detail.settings.field.forceFullscreen.label')}
              </label>
              <p className="text-xs text-text-tertiary">
                {t('detail.settings.field.forceFullscreen.hint')}
              </p>
            </div>
            <Switch
              id="screen-force-fullscreen"
              checked={watch('forceFullscreen')}
              onCheckedChange={(v) => setValue('forceFullscreen', v, { shouldDirty: true })}
              data-testid="screen-force-fullscreen-switch"
            />
          </div>
        </div>
      </CollapsibleSection>

      {/* Submit row — sticky on mobile so a long settings page never hides the
          save button. Each sub-page saves independently; there is no shared
          save across the three. */}
      <div className="sticky bottom-0 z-10 -mx-2 flex items-center justify-end gap-2 rounded-md bg-bg-primary/80 px-2 py-2 backdrop-blur sm:static sm:mx-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
        <Button type="submit" disabled={!isDirty || isSubmitting}>
          {isSubmitting ? t('detail.action.saving') : t('detail.action.saveChanges')}
        </Button>
      </div>
    </form>
  );
}
