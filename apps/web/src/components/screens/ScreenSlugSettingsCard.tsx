'use client';

import { useEffect, useMemo, useRef, type ChangeEvent } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import { Link2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Screen } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Alert } from '@/components/shared/alert';
import { FormField } from '@/components/shared/form-field';
import { CollapsibleSection } from '@/components/shared/collapsible-section';
import { useScreenDetail } from '@/components/screens/ScreenDetailProvider';
import { updateScreen } from '@/lib/screens-api';
import { useScreensStore } from '@/stores/screensStore';
import { rewriteScreenSlugInUrl } from '@/lib/screen-route';
import { sanitizeSlugInput } from '@/lib/slug-input';
import { useErrorMessage } from '@/hooks/useErrorMessage';

/** The only field this card owns — renaming the URL is its whole job. */
interface SlugValues {
  slug: string;
}

function defaultsFor(screen: Screen): SlugValues {
  return { slug: screen.slug };
}

/**
 * URL slug — `/screens/<slug>/settings/advanced`.
 *
 * Split out of the old identity section and moved to Advanced deliberately:
 * changing a slug invalidates every previously shared player URL, so it does
 * not belong next to a routine rename on the General page.
 */
export function ScreenSlugSettingsCard(): JSX.Element {
  const t = useTranslations('screens');
  const getErrorMessage = useErrorMessage();
  const { screen } = useScreenDetail();

  const schema = useMemo(
    () =>
      z.object({
        slug: z
          .string()
          .trim()
          .toLowerCase()
          .min(4, t('detail.validation.slugMin'))
          .max(64, t('detail.validation.slugMax'))
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, t('detail.validation.slugPattern')),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isSubmitting, isDirty, dirtyFields },
  } = useForm<SlugValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: defaultsFor(screen),
  });

  // Identity guard for the `keepDirtyValues` re-seed below — same contract as
  // ScreenGeneralSettingsCard: dirty values belong to the screen they were
  // typed for, so a card handed a different screen in place must not carry a
  // half-typed slug across.
  const seededScreenId = useRef(screen.id);

  // Re-seed when the SERVER's copy of the one field this card owns changes.
  // Keyed on that VALUE, never on the `screen` object identity: `patchStatus`
  // (screensStore) returns a fresh `{...existing, …}` object on every
  // `screen:status` socket event, and the dashboard socket is live app-wide. An
  // identity key therefore fired this reset on every heartbeat of a paired
  // player — reverting the half-typed slug AND driving `isDirty` false, which
  // greys Save back out and makes the shell's unsaved-changes guard report clean
  // at the exact moment the work was destroyed. Both sibling cards were fixed
  // for this; Advanced was left on the object key.
  useEffect(() => {
    const sameScreen = seededScreenId.current === screen.id;
    seededScreenId.current = screen.id;
    // A genuine remote re-slug (another admin, or our own post-save upsert)
    // still lands here, possibly mid-typing. `keepDirtyValues` takes the
    // server's value only while the operator has not touched the field.
    reset(defaultsFor(screen), { keepDirtyValues: sameScreen });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reset, screen.id, screen.slug]);

  // Live char-strip on the slug input so capitals / spaces / "@" can't
  // land in form state. The zod regex still catches structural rules on
  // submit.
  const slugRegister = register('slug');
  const handleSlugChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const cleaned = sanitizeSlugInput(event.target.value);
    if (cleaned !== event.target.value) {
      event.target.value = cleaned;
    }
    setValue('slug', cleaned, { shouldDirty: true, shouldValidate: false });
    void slugRegister.onChange(event);
  };

  const onSubmit = async (values: SlugValues): Promise<void> => {
    try {
      // Nothing touched — re-seed and skip the request entirely rather than
      // PATCHing the slug back to its own value.
      if (!dirtyFields.slug) {
        reset(defaultsFor(screen));
        return;
      }

      const updated = await updateScreen(screen.id, { slug: values.slug });
      useScreensStore.getState().upsertScreen(updated);
      notify.success(t('detail.toast.settingsSaved'));

      // The dashboard URL must follow the rename. `rewriteScreenSlugInUrl`
      // swaps ONLY the identifier segment and keeps the sub-route: the
      // operator is standing on `/settings/advanced` when this fires, and the
      // pre-split literal `/screens/${slug}` rewrite would have teleported the
      // address bar to Overview while the UI stayed put — a reload then lands
      // them on the wrong page. Never rebuild that template inline.
      if (updated.slug !== screen.slug) {
        rewriteScreenSlugInUrl(updated.slug);
      }
      reset(defaultsFor(updated));
    } catch (err: unknown) {
      notify.error(t('detail.toast.saveFailed', { reason: getErrorMessage(err) }));
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <CollapsibleSection
        title={t('detail.settings.sections.url')}
        icon={Link2}
        defaultOpen
        testId="settings-section-url"
      >
        <div className="space-y-4">
          <FormField
            label={t('detail.settings.field.slug.label')}
            required
            error={errors.slug?.message}
            hint={t('detail.settings.field.slug.hint')}
          >
            {(p) => (
              <Input
                {...p}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                inputMode="url"
                {...slugRegister}
                onChange={handleSlugChange}
              />
            )}
          </FormField>

          {/* The testid sits on a wrapper, not on <Alert>: Alert takes a fixed
              prop set with no rest spread, so the `data-testid` the pre-split
              code passed to it was silently dropped and never reached the DOM.
              Wrapping keeps the shared component unforked (Rule 14) while
              making the id real for the rename regression test. */}
          {dirtyFields.slug && (
            <div data-testid="slug-change-warning">
              <Alert variant="warning">
                {t('detail.settings.field.slug.changeWarning')}
              </Alert>
            </div>
          )}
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
