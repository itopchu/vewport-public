'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { ShieldAlert, Siren } from 'lucide-react';
import type { Screen } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Switch } from '@/components/shared/switch';
import { FormField } from '@/components/shared/form-field';
import { CollapsibleSection } from '@/components/shared/collapsible-section';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { setEmergencyOverride } from '@/lib/screens-api';
import { useScreensStore } from '@/stores/screensStore';
import { useErrorMessage } from '@/hooks/useErrorMessage';

// =============================================================================
// Emergency override — danger disclosure, confirm-gated takeover
// =============================================================================

export function EmergencyOverrideSection({ screen }: { screen: Screen }): JSX.Element {
  const t = useTranslations('screens');
  const getErrorMessage = useErrorMessage();
  const { confirm, confirmElement } = useConfirm();
  const active = Boolean(screen.emergencyOverrideUrl);
  const [enabled, setEnabled] = useState(active);
  const [url, setUrl] = useState(screen.emergencyOverrideUrl ?? '');
  const [busy, setBusy] = useState(false);

  // Resync local state if the screen prop changes underneath (e.g. an
  // out-of-band store update or another tab clearing the override).
  useEffect(() => {
    setEnabled(Boolean(screen.emergencyOverrideUrl));
    setUrl(screen.emergencyOverrideUrl ?? '');
  }, [screen.emergencyOverrideUrl]);

  const trimmed = url.trim();
  const isValidUrl = /^https?:\/\//i.test(trimmed);

  const handleTakeover = async (): Promise<void> => {
    if (!isValidUrl) {
      notify.error(t('detail.validation.livestreamUrl'));
      return;
    }
    const ok = await confirm({
      title: t('detail.settings.emergency.confirmTakeoverTitle'),
      body: t('detail.settings.emergency.confirmTakeoverBody'),
      confirmLabel: t('detail.settings.emergency.confirmTakeoverLabel'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const updated = await setEmergencyOverride(screen.id, trimmed);
      useScreensStore.getState().upsertScreen(updated);
      notify.success(t('detail.toast.emergencySet'));
    } catch (err: unknown) {
      notify.error(t('detail.toast.saveFailed', { reason: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  };

  const handleEnd = async (): Promise<void> => {
    setBusy(true);
    try {
      const updated = await setEmergencyOverride(screen.id, null);
      useScreensStore.getState().upsertScreen(updated);
      setEnabled(false);
      setUrl('');
      notify.success(t('detail.toast.emergencyCleared'));
    } catch (err: unknown) {
      notify.error(t('detail.toast.saveFailed', { reason: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <CollapsibleSection
      title={t('detail.settings.emergency.sectionTitle')}
      icon={Siren}
      description={t('detail.settings.emergency.description')}
      defaultOpen={false}
      tone="danger"
      badge={
        active ? (
          <span
            data-testid="emergency-active-badge"
            className="inline-flex items-center gap-1 rounded-full bg-[color:color-mix(in_oklch,var(--danger)_15%,transparent)] px-2 py-0.5 text-xs font-medium text-[color:var(--tone-error-fg)]"
          >
            <ShieldAlert className="h-3 w-3" aria-hidden />
            {t('detail.settings.emergency.active')}
          </span>
        ) : undefined
      }
      testId="settings-section-emergency"
    >
      {confirmElement}
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Switch
            id="emergency-enable"
            checked={enabled}
            onCheckedChange={setEnabled}
            disabled={busy || active}
            data-testid="emergency-enable-switch"
          />
          <label
            htmlFor="emergency-enable"
            className="cursor-pointer text-sm font-medium text-text-primary"
          >
            {t('detail.settings.emergency.enable')}
          </label>
        </div>

        {(enabled || active) && (
          <FormField label={t('detail.settings.emergency.urlLabel')}>
            {(p) => (
              <Input
                {...p}
                type="url"
                inputMode="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={t('detail.settings.field.livestream.placeholder')}
                disabled={busy || active}
                data-testid="emergency-url-input"
              />
            )}
          </FormField>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {!active && (
            <Button
              type="button"
              variant="danger"
              onClick={() => void handleTakeover()}
              disabled={busy || !enabled || !isValidUrl}
              data-testid="emergency-takeover-button"
            >
              <Siren className="h-4 w-4" aria-hidden />
              {t('detail.settings.emergency.confirmTakeoverLabel')}
            </Button>
          )}
          {active && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => void handleEnd()}
              disabled={busy}
              data-testid="emergency-end-button"
            >
              {t('detail.settings.emergency.endTakeover')}
            </Button>
          )}
        </div>
      </div>
    </CollapsibleSection>
  );
}
