'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import { Tag, UserCog } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Screen } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { FormField } from '@/components/shared/form-field';
import { CollapsibleSection } from '@/components/shared/collapsible-section';
import { useScreenDetail } from '@/components/screens/ScreenDetailProvider';
import { assignGroup, updateScreen, type UpdateScreenPayload } from '@/lib/screens-api';
import { rewriteScreenSlugInUrl } from '@/lib/screen-route';
import { useSitesQuery } from '@/hooks/useSites';
import { useGroupsList, useScreensStore } from '@/stores/screensStore';
import { env } from '@/lib/env';
import { useErrorMessage } from '@/hooks/useErrorMessage';

/**
 * Fields this card owns. Deliberately narrow: the pre-split form carried all
 * eight settings fields in one `useForm`, so a save on any sub-page would
 * PATCH whatever else happened to be dirty. Each sub-page now owns a disjoint
 * slice, and the type is the enforcement — a field absent here cannot reach
 * the API from this card at all.
 */
interface GeneralValues {
  name: string;
  siteId: string;
  currentGroupId: string;
}

function defaultsFor(screen: Screen): GeneralValues {
  return {
    name: screen.name,
    // '' rather than null: a native <select> value must be a string, and the
    // empty option is what "no group" means on the wire (mapped back to null
    // on submit).
    siteId: screen.siteId ?? '',
    currentGroupId: screen.currentGroupId ?? '',
  };
}

/**
 * General settings — `/screens/<slug>/settings`.
 *
 * Identity (name) plus placement (site + group). Two endpoints back this one
 * form: `updateScreen` for the screen row and `assignGroup` for the group
 * membership, both gated on `dirtyFields` so saving a rename can never
 * re-assign a group the operator never touched.
 */
export function ScreenGeneralSettingsCard(): JSX.Element {
  const t = useTranslations('screens');
  const getErrorMessage = useErrorMessage();
  const { screen } = useScreenDetail();
  const groups = useGroupsList();
  // Sites (locations) the screen can be moved between. Org-level read — a slow
  // / failed fetch just leaves the picker with the screen's current site.
  const { data: sites } = useSitesQuery();

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, t('detail.validation.nameRequired')).max(255),
        siteId: z.string(),
        currentGroupId: z.string(),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, isDirty, dirtyFields },
  } = useForm<GeneralValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: defaultsFor(screen),
  });

  // Identity guard for the `keepDirtyValues` re-seed below: dirty values belong
  // to the screen they were typed for. Changing the `[id]` segment remounts the
  // layout (and this card) today, but if the card were ever handed a different
  // screen in place, keeping the values would bleed one screen's half-typed name
  // onto another.
  const seededScreenId = useRef(screen.id);

  // Re-seed when the SERVER's copy of the fields this card owns changes.
  // Keyed on those VALUES, never on the `screen` object identity: `patchStatus`
  // / `patchPlaylist` (screensStore) return a fresh `{...existing, …}` object on
  // every `screen:status` socket event, and the dashboard socket is live
  // app-wide. An identity key therefore fires this reset each time a paired
  // player's heartbeat advances `lastSeenAt` — silently discarding whatever the
  // operator had typed and greying Save back out mid-edit.
  useEffect(() => {
    const sameScreen = seededScreenId.current === screen.id;
    seededScreenId.current = screen.id;
    // Narrow deps stop the heartbeat resets, but a real remote edit (another
    // admin renaming this screen, or our own post-save upsert) still lands here
    // — possibly mid-typing. `keepDirtyValues` takes the server's value for
    // every untouched field while leaving fields the operator is editing intact
    // AND dirty, so Save stays live and no input is discarded unasked.
    reset(defaultsFor(screen), { keepDirtyValues: sameScreen });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reset, screen.id, screen.name, screen.siteId, screen.currentGroupId]);

  const onSubmit = async (values: GeneralValues): Promise<void> => {
    // Only mutate what the user actually touched. Submitting an unrelated
    // change (rename, group swap) can never clobber a content binding because
    // every API call is gated on dirtyFields.

    // Two endpoints back this form, so a save can land half-way. `effective`
    // tracks the newest response that actually succeeded; both the success and
    // the failure path publish exactly that, once.
    let effective: Screen = screen;

    // Publish a settled server response: store first (so the topbar, nav and
    // every other subscriber agree), then follow the URL if the API re-slugged
    // the screen. Deliberately NOT called between the two requests — an interim
    // upsert produces a new `screen` object, which re-runs the re-seed effect
    // above while the second request is still in flight.
    const publish = (next: Screen): void => {
      useScreensStore.getState().upsertScreen(next);
      // A rename re-addresses the screen even though this card owns no slug
      // field: the API regenerates the slug from the new name whenever `name`
      // changed and no explicit `slug` was sent (screens.service
      // `regenerateSlug`). So guard on the RESPONSE's slug, never on which local
      // field was dirty — otherwise the nav hrefs (built from `screen.slug`)
      // jump to the new URL while the address bar keeps the old one, and the
      // operator's next F5 / bookmark / shared link 404s on a screen that
      // plainly exists.
      if (next.slug !== screen.slug) rewriteScreenSlugInUrl(next.slug);
    };

    try {
      const baseChanges: Pick<UpdateScreenPayload, 'name' | 'siteId'> = {};
      if (dirtyFields.name) baseChanges.name = values.name;
      // Moving the screen to another site (location). Only sent when changed.
      if (dirtyFields.siteId && values.siteId) baseChanges.siteId = values.siteId;
      if (Object.keys(baseChanges).length > 0) {
        effective = await updateScreen(screen.id, baseChanges);
      }

      if (dirtyFields.currentGroupId) {
        const nextGroupId = values.currentGroupId === '' ? null : values.currentGroupId;
        effective = await assignGroup(screen.id, nextGroupId);
      }

      publish(effective);
      notify.success(t('detail.toast.settingsSaved'));
      // Re-seed from whichever response landed last, so the form's dirty
      // baseline matches the server rather than the pre-save values.
      reset(defaultsFor(effective));
    } catch (err: unknown) {
      // Partial success is the dangerous case: `updateScreen` committed and
      // `assignGroup` then failed. Publish the half that DID land (otherwise the
      // rest of the app shows a stale name, and a regenerated slug would leave
      // the address bar dead), but re-seed with `keepDirtyValues` so the group
      // the operator picked stays selected and stays dirty — a plain reset would
      // snap the select back and disable Save, leaving them looking at a failure
      // they cannot retry.
      if (effective !== screen) publish(effective);
      notify.error(t('detail.toast.saveFailed', { reason: getErrorMessage(err) }));
      reset(defaultsFor(effective), { keepDirtyValues: true });
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {/* Identity — the slug half of the old identity section moved to
          Advanced (`settings-section-url`), because renaming a screen is a
          routine edit while changing its URL breaks shared player links. */}
      <CollapsibleSection
        title={t('detail.settings.sections.identity')}
        icon={UserCog}
        defaultOpen
        testId="settings-section-identity"
      >
        <FormField
          label={t('detail.settings.field.name.label')}
          required
          error={errors.name?.message}
        >
          {(p) => <Input {...p} {...register('name')} />}
        </FormField>
      </CollapsibleSection>

      {/* Placement — site (location) + group. Open by default: pre-split this
          section was collapsed, but it was one of five sections then and is
          one of two now — leaving it shut would render a near-empty page, the
          same hidden-controls confusion the collapsed KioskSection caused. */}
      <CollapsibleSection
        title={t('detail.settings.sections.group')}
        icon={Tag}
        defaultOpen
        testId="settings-section-group"
      >
        <div className="space-y-4">
          {/* Site picker is kiosk-only surface area (sites exist to scope
              kiosks) — hidden while the kiosk system is dark. */}
          {env.kioskEnabled && sites && sites.length > 1 && (
            <FormField
              label={t('detail.settings.field.site.label')}
              hint={t('detail.settings.field.site.hint')}
            >
              {(p) => (
                <Select {...p} {...register('siteId')} data-testid="screen-site-select">
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              )}
            </FormField>
          )}

          <FormField
            label={t('detail.settings.field.group.label')}
            hint={t('detail.settings.field.group.hint')}
          >
            {(p) => (
              <Select {...p} {...register('currentGroupId')}>
                <option value="">{t('detail.settings.field.group.optionNone')}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            )}
          </FormField>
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
