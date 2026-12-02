'use client';

import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { useForm, type SubmitHandler } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import {
  Check,
  CheckCircle2,
  Copy,
  Lock,
  Monitor,
  RectangleHorizontal,
  RectangleVertical,
  Smartphone,
  Square,
  Tv,
  type LucideIcon,
} from 'lucide-react';
import { ScreenOrientation } from '@vewport/shared-types';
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
import { FormField } from '@/components/shared/form-field';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { HelpHint } from '@/components/shared/HelpHint';
import { createScreen, type CreateScreenResult } from '@/lib/screens-api';
import { useGroupsList, useScreensStore } from '@/stores/screensStore';
import { useAuthStore } from '@/stores/authStore';
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';
import { usePairingPolicy } from '@/hooks/usePairingPolicy';
import { useActiveSite } from '@/hooks/useSites';
import { env } from '@/lib/env';
import { cn } from '@/lib/utils';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { PairingCodeView } from './PairingCodeView';
import { PairingScanner } from './PairingScanner';
import {
  RATIO_PRESETS,
  useRatioBoundResolution,
  type RatioPresetId,
} from './useRatioBoundResolution';

/**
 * Icon per ratio preset — each option reads as "icon + exact ratio"
 * (e.g. a TV + 16:9) rather than a prose example, which is both
 * locale-neutral and legible at mobile widths.
 */
const RATIO_PRESET_ICONS: Record<Exclude<RatioPresetId, 'custom'>, LucideIcon> = {
  '16x9': Tv,
  '21x9': RectangleHorizontal,
  '4x3': Monitor,
  '1x1': Square,
  '9x16': Smartphone,
  '3x4': RectangleVertical,
};

interface AddScreenModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (screenId: string) => void;
}

/**
 * Screen sizing is anchored on the SAME aspect-ratio model the screen
 * Settings tab uses. The operator picks a ratio preset (or "custom") and
 * a reference width; height is derived from the ratio and orientation
 * follows the preset. `resolutionW/H` + `orientation` are submitted — all
 * derivable client-side, so no DTO or migration change is needed.
 */
interface FormValues {
  name: string;
  orientation: ScreenOrientation;
  resolutionW: number;
  resolutionH: number;
  groupId?: string;
  siteId?: string;
}

const DEFAULT_VALUES: FormValues = {
  name: '',
  orientation: ScreenOrientation.LANDSCAPE,
  resolutionW: 1920,
  resolutionH: 1080,
  groupId: '',
  siteId: '',
};

function aspectLabel(w: number, h: number): string {
  if (!w || !h) return '—';
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(w, h);
  return `${w / d}:${h / d}`;
}

export function AddScreenModal({
  open,
  onOpenChange,
  onCreated,
}: AddScreenModalProps): JSX.Element {
  const t = useTranslations('screens.add');
  const tCommon = useTranslations('common');
  const getErrorMessage = useErrorMessage();
  const tHelp = useTranslations('help');
  const tRestrict = useTranslations('screens.pairing.orgSettings');
  // Workspace pairing lock (ADR 175): a screen that does not exist yet has
  // no per-screen override, so the org default IS the effective lock — the
  // hook is called org-level here (no screen arg). While the lock is ON the
  // pairing step would 403 for every role including the OWNER (only
  // SUPER_ADMIN bypasses), and the server also suppresses the create-time
  // code mint (`pairing: null`) — show the pairing-locked notice in place
  // of the scanner instead of a confusing dead-end.
  const { restricted } = usePairingPolicy();
  const groups = useGroupsList();
  // Sites (locations) the new screen can belong to. Defaults to the active
  // site so the screen lands under the location the operator is working in.
  const { sites, activeSiteId } = useActiveSite();
  const upsertScreen = useScreensStore((state) => state.upsertScreen);
  const activeOrgSlug = useAuthStore((state) =>
    state.organizations.find((o) => o.id === state.activeOrgId)?.slug,
  );

  const [step, setStep] = useState<'form' | 'pairing'>('form');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [result, setResult] = useState<CreateScreenResult | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  // Default to the new add-first-then-scan flow; the operator can fall back to
  // the legacy "show a code, device types it" view for keyboard-less devices
  // that read the dashboard's ?code= deep link or that have no camera.
  const [showLegacyCode, setShowLegacyCode] = useState<boolean>(false);

  // Schema is rebuilt whenever `t` changes (locale switch) so the
  // validation messages stay in the active language.
  const formSchema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(1, t('validation.nameRequired'))
          .max(255, t('validation.nameMax')),
        orientation: z.nativeEnum(ScreenOrientation),
        resolutionW: z.coerce.number().int().min(320).max(7680),
        resolutionH: z.coerce.number().int().min(240).max(4320),
        groupId: z.string().optional(),
        siteId: z.string().optional(),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    watch,
    reset,
    setValue,
    formState: { errors },
  } = useForm<z.input<typeof formSchema>, unknown, FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(formSchema),
    defaultValues: DEFAULT_VALUES,
  });

  const watchedW = Number(watch('resolutionW')) || 0;
  const watchedH = Number(watch('resolutionH')) || 0;

  // Aspect-ratio binding — mirrors the screen Settings tab. The operator
  // picks a ratio (or custom) + a reference width; height auto-derives and
  // orientation follows the preset. The hook seeds its highlight from the
  // stable defaults; `pickPreset` keeps form + highlight in lockstep. The
  // onChange is memoized so the hook's `pickPreset` keeps a stable identity
  // (it is depended on by the close-reset effect below).
  const applyResolution = useCallback(
    (next: { resolutionW: number; resolutionH: number; orientation: ScreenOrientation }): void => {
      setValue('resolutionW', next.resolutionW, { shouldValidate: true });
      setValue('resolutionH', next.resolutionH, { shouldValidate: true });
      setValue('orientation', next.orientation, { shouldValidate: true });
    },
    [setValue],
  );
  const ratio = useRatioBoundResolution({
    initialW: DEFAULT_VALUES.resolutionW,
    initialH: DEFAULT_VALUES.resolutionH,
    initialOrientation: DEFAULT_VALUES.orientation,
    onChange: applyResolution,
  });
  const pickPreset = ratio.pickPreset;

  // Width is the operator's reference; height auto-derives via the hook
  // whenever a non-custom ratio preset is active.
  const widthRegister = register('resolutionW');
  const handleWidthChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const next = Number(event.target.value) || 0;
    ratio.changeWidth(next);
    void widthRegister.onChange(event);
  };

  useEffect(() => {
    if (open) {
      // Seed the site picker with the active site (location) so a new screen
      // defaults to where the operator is working. Does not mark the form
      // dirty — it just primes the optional select.
      setValue('siteId', activeSiteId ?? '');
      return;
    }
    // Reset on close so reopening is clean. `pickPreset` snaps both the
    // form's resolution AND the hook's highlight back to the default
    // ratio so a prior custom pick can't linger into the next open.
    setStep('form');
    setResult(null);
    setSubmitting(false);
    setShowLegacyCode(false);
    setCopiedUrl(false);
    reset(DEFAULT_VALUES);
    pickPreset('16x9', DEFAULT_VALUES.resolutionW);
  }, [open, reset, pickPreset, setValue, activeSiteId]);

  const onSubmit: SubmitHandler<FormValues> = async (values) => {
    setSubmitting(true);
    try {
      const created = await createScreen({
        name: values.name.trim(),
        orientation: values.orientation,
        resolutionW: values.resolutionW,
        resolutionH: values.resolutionH,
        currentGroupId:
          values.groupId && values.groupId.length > 0 ? values.groupId : undefined,
        siteId:
          values.siteId && values.siteId.length > 0 ? values.siteId : undefined,
      });
      upsertScreen(created.screen);
      // Phase 4 #8 (ADR 191): the workflow stepper caches "has any screen"
      // for 60s (`workflowProgressStore`) — bump its generation so a fresh
      // pair no longer waits out that TTL to stop showing the stale step.
      useWorkflowProgressStore.getState().bumpGeneration();
      setResult(created);
      setStep('pairing');
      notify.success(t('toast.success', { name: created.screen.name }));
    } catch (error: unknown) {
      notify.error(t('toast.failure', { message: getErrorMessage(error) }));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDone = (): void => {
    if (result) {
      onCreated?.(result.screen.id);
    }
    onOpenChange(false);
  };

  const handleCancel = (): void => {
    onOpenChange(false);
  };

  const handleCopyPlayerUrl = async (url: string): Promise<void> => {
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1500);
      notify.success(t('paired.urlCopied'));
    } catch (error: unknown) {
      notify.error(t('paired.urlCopyFailed', { message: getErrorMessage(error) }));
    }
  };

  const isPairing = step === 'pairing';

  // The kiosk URL the operator must open ON the display device so the pairing
  // code/QR appears there. Namespaced per org as `{playerUrl}/{orgSlug}/{slug}`
  // (matches PairingAccessCard / PairingCodeView); falls back to the legacy
  // `{playerUrl}/{slug}` shape when the org slug is unavailable.
  const playerUrl = result
    ? activeOrgSlug && activeOrgSlug.length > 0
      ? env.playerUrl + '/' + activeOrgSlug + '/' + result.screen.slug
      : env.playerUrl + '/' + result.screen.slug
    : '';
  const playerUrlDisplay = playerUrl.replace(/^https?:\/\//, '');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideCloseButton={isPairing}
        onInteractOutside={(event) => {
          if (isPairing) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (isPairing) event.preventDefault();
        }}
        className="max-w-lg"
      >
        {!isPairing && (
          <>
            <DialogHeader>
              <DialogTitle>{t('title')}</DialogTitle>
              <DialogDescription>{t('description')}</DialogDescription>
            </DialogHeader>
            <form
              onSubmit={handleSubmit(onSubmit)}
              className="space-y-4"
              noValidate
            >
              <FormField label={t('fields.name')} required error={errors.name?.message}>
                {(field) => (
                  <Input
                    {...field}
                    placeholder={t('placeholders.name')}
                    error={Boolean(errors.name)}
                    {...register('name')}
                  />
                )}
              </FormField>

              <FormField label={t('fields.ratio')}>
                {() => (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {RATIO_PRESETS.map((p) => {
                      const Icon = RATIO_PRESET_ICONS[p.id];
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => ratio.pickPreset(p.id, watchedW)}
                          aria-pressed={ratio.preset === p.id}
                          className={cn(
                            'flex items-center gap-2 rounded-md border px-3 py-2 text-left text-xs font-medium transition-colors',
                            ratio.preset === p.id
                              ? 'border-accent-primary bg-accent-primary-muted/30 text-text-primary'
                              : 'border-border bg-bg-secondary text-text-secondary hover:border-accent-primary/60',
                          )}
                        >
                          <Icon
                            aria-hidden
                            className={cn(
                              'h-4 w-4 shrink-0',
                              ratio.preset === p.id
                                ? 'text-accent-primary'
                                : 'text-text-tertiary',
                            )}
                          />
                          <span className="min-w-0 truncate tabular-nums">
                            {`${p.w}:${p.h}`}
                          </span>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => ratio.pickPreset('custom', watchedW)}
                      aria-pressed={ratio.isCustom}
                      className={cn(
                        'flex items-center justify-center rounded-md border px-3 py-2 text-xs font-medium transition-colors',
                        ratio.isCustom
                          ? 'border-accent-primary bg-accent-primary-muted/30 text-text-primary'
                          : 'border-border bg-bg-secondary text-text-secondary hover:border-accent-primary/60',
                      )}
                    >
                      {t('ratioPreset.custom')}
                    </button>
                  </div>
                )}
              </FormField>

              <FormField
                label={t('fields.orientation')}
                error={errors.orientation?.message}
              >
                {(field) => (
                  <select
                    {...field}
                    className="flex h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted disabled:cursor-not-allowed disabled:opacity-60"
                    disabled={!ratio.isCustom}
                    {...register('orientation')}
                  >
                    <option value={ScreenOrientation.LANDSCAPE}>
                      {t('orientation.landscape')}
                    </option>
                    <option value={ScreenOrientation.PORTRAIT}>
                      {t('orientation.portrait')}
                    </option>
                  </select>
                )}
              </FormField>

              <div className="grid grid-cols-2 gap-4">
                <FormField
                  label={t('fields.width')}
                  required
                  error={errors.resolutionW?.message}
                  hint={t('fields.widthHint')}
                >
                  {(field) => (
                    <Input
                      {...field}
                      type="number"
                      inputMode="numeric"
                      min={320}
                      max={7680}
                      placeholder={t('placeholders.width')}
                      error={Boolean(errors.resolutionW)}
                      {...widthRegister}
                      onChange={handleWidthChange}
                    />
                  )}
                </FormField>
                <FormField
                  label={t('fields.height')}
                  required
                  error={errors.resolutionH?.message}
                  hint={ratio.isCustom ? undefined : t('fields.heightAutoHint')}
                >
                  {(field) => (
                    <Input
                      {...field}
                      type="number"
                      inputMode="numeric"
                      min={240}
                      max={4320}
                      placeholder={t('placeholders.height')}
                      disabled={!ratio.isCustom}
                      error={Boolean(errors.resolutionH)}
                      {...register('resolutionH')}
                    />
                  )}
                </FormField>
              </div>

              <p className="text-xs text-text-tertiary">
                {t('aspectHint', { ratio: aspectLabel(watchedW, watchedH) })}
              </p>

              {/* Site picker is kiosk-only surface area (sites exist to scope
                  kiosks) — hidden while the kiosk system is dark. */}
              {env.kioskEnabled && sites.length > 1 && (
                <FormField
                  label={t('fields.site')}
                  error={errors.siteId?.message}
                  hint={t('fields.siteHint')}
                >
                  {(field) => (
                    <select
                      {...field}
                      className="flex h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
                      {...register('siteId')}
                    >
                      {sites.map((site) => (
                        <option key={site.id} value={site.id}>
                          {site.name}
                        </option>
                      ))}
                    </select>
                  )}
                </FormField>
              )}

              {groups.length > 0 && (
                <FormField label={t('fields.group')} error={errors.groupId?.message}>
                  {(field) => (
                    <select
                      {...field}
                      className="flex h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
                      {...register('groupId')}
                    >
                      <option value="">{t('group.ungrouped')}</option>
                      {groups.map((group) => (
                        <option key={group.id} value={group.id}>
                          {group.name}
                        </option>
                      ))}
                    </select>
                  )}
                </FormField>
              )}

              <DialogFooter>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleCancel}
                  disabled={submitting}
                >
                  {tCommon('cancel')}
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? t('submitting') : t('submit')}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}

        {isPairing && result && (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-[1.125rem] w-[1.125rem] text-status-success"
                  aria-hidden
                />
                <DialogTitle>{t('paired.title')}</DialogTitle>
              </div>
              <DialogDescription>{t('paired.description')}</DialogDescription>
            </DialogHeader>
            <div className="py-2">
              {/* ST-9: the kiosk URL the operator must open ON the display
                  device first — the pairing code/QR they then scan only appears
                  once that URL is open there. It was computed but never shown,
                  leaving a chicken-and-egg ("scan the code" with no code yet). */}
              {playerUrlDisplay ? (
                <div className="mb-4 rounded-lg border border-border bg-bg-secondary p-3">
                  <div className="flex items-center gap-1.5">
                    <p className="text-xs font-medium text-text-secondary">
                      {t('paired.openUrlStep')}
                    </p>
                    <HelpHint
                      testId="screen-supported-displays-help"
                      label={tHelp('hints.supportedDisplays.label')}
                      title={tHelp('hints.supportedDisplays.title')}
                      text={tHelp('hints.supportedDisplays.body')}
                      learnMoreHref="/help#screens"
                      learnMoreLabel={tHelp('learnMore')}
                    />
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded bg-bg-tertiary px-2 py-1.5 font-mono text-xs text-text-primary">
                      {playerUrlDisplay}
                    </code>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleCopyPlayerUrl(playerUrl)}
                      aria-label={t('paired.copyUrl')}
                    >
                      {copiedUrl ? (
                        <Check className="h-3.5 w-3.5" aria-hidden />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden />
                      )}
                    </Button>
                  </div>
                </div>
              ) : null}
              {/* Server truth first: a null pairing means the workspace
                  pairing lock suppressed the code mint (ADR 175) — show the
                  locked notice even if the client-side policy fetch lagged. */}
              {restricted || result.pairing === null ? (
                <div
                  className="flex flex-wrap items-start gap-3 rounded-md border border-border bg-bg-secondary p-3"
                  data-testid="add-screen-pairing-restricted"
                >
                  <Lock
                    className="mt-0.5 h-4 w-4 shrink-0 text-text-tertiary"
                    aria-hidden
                  />
                  <p className="min-w-0 text-xs text-text-secondary">
                    {tRestrict('restrictedHint')}
                  </p>
                </div>
              ) : showLegacyCode ? (
                <>
                  <PairingCodeView
                    code={result.pairing.code}
                    expiresAt={result.pairing.expiresAt}
                    screenSlug={result.screen.slug}
                    orgSlug={activeOrgSlug}
                  />
                  <p className="mt-4 text-center text-xs text-text-tertiary">
                    {t('paired.warning')}
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowLegacyCode(false)}
                    className="mt-3 block w-full text-center text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
                  >
                    {t('paired.scanInstead')}
                  </button>
                </>
              ) : (
                <>
                  <PairingScanner screenId={result.screen.id} onBound={handleDone} />
                  <button
                    type="button"
                    onClick={() => setShowLegacyCode(true)}
                    className="mt-3 block w-full text-center text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
                  >
                    {t('paired.noCamera')}
                  </button>
                </>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={handleDone}>
                {tCommon('done')}
              </Button>
            </DialogFooter>
          </>
        )}

        {isPairing && !result && (
          <div className="py-6">
            <LoadingSpinner label={t('preparing')} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
