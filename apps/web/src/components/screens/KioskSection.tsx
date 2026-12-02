'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Store } from 'lucide-react';
import {
  KIOSK_CAPABILITY_KEYS,
  ScreenDeviceKind,
  type KioskCapabilityKey,
  type Screen,
  type ScreenCapabilities,
} from '@vewport/shared-types';
import { CollapsibleSection } from '@/components/shared/collapsible-section';
import { FormField } from '@/components/shared/form-field';
import { Switch } from '@/components/shared/switch';
import { useKioskAppsQuery } from '@/hooks/useKioskApps';
import { bindKioskAppToScreen } from '@/lib/kiosk-api';
import { updateScreen } from '@/lib/screens-api';
import { useScreensStore } from '@/stores/screensStore';
import { useErrorMessage } from '@/hooks/useErrorMessage';

const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted disabled:cursor-not-allowed disabled:opacity-60';

/**
 * Interactive-kiosk controls on the screen Settings tab. Promote a screen to a
 * `kiosk`, declare its hardware capabilities, and bind the Kiosk App it runs as
 * its interactive overlay. Each control saves immediately (and fires
 * `config:updated`, server-side, so a live player picks the overlay up at once).
 * Self-contained: it manages its own optimistic state and syncs the screens
 * store on success, so it never entangles with the Settings form.
 */
export function KioskSection({ screen }: { screen: Screen }): JSX.Element {
  const t = useTranslations('screens.detail.kiosk');
  const getErrorMessage = useErrorMessage();
  // The picker must offer apps from THIS screen's site (its location), not the
  // dashboard's active site — a kiosk app can only be bound to a same-site
  // screen (enforced server-side), and the screens list is org-wide so the
  // active site rarely matches the screen being edited.
  const { data: apps } = useKioskAppsQuery(screen.siteId);
  const upsertScreen = useScreensStore((s) => s.upsertScreen);

  const [deviceKind, setDeviceKind] = useState<ScreenDeviceKind>(
    screen.deviceKind ?? ScreenDeviceKind.DISPLAY,
  );
  const [caps, setCaps] = useState<ScreenCapabilities>(screen.capabilities ?? {});
  const [appId, setAppId] = useState<string>(screen.currentKioskAppId ?? '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDeviceKind(screen.deviceKind ?? ScreenDeviceKind.DISPLAY);
    setCaps(screen.capabilities ?? {});
    setAppId(screen.currentKioskAppId ?? '');
  }, [screen.id, screen.deviceKind, screen.capabilities, screen.currentKioskAppId]);

  const isKiosk = deviceKind === ScreenDeviceKind.KIOSK;

  const saveDeviceKind = async (next: ScreenDeviceKind): Promise<void> => {
    const prev = deviceKind;
    setDeviceKind(next);
    setBusy(true);
    try {
      const updated = await updateScreen(screen.id, { deviceKind: next });
      upsertScreen(updated);
      notify.success(t('toast.saved'));
    } catch (err: unknown) {
      setDeviceKind(prev);
      notify.error(t('toast.failed', { reason: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  };

  const toggleCapability = async (
    key: KioskCapabilityKey,
    value: boolean,
  ): Promise<void> => {
    const prev = caps;
    const next: ScreenCapabilities = { ...caps, [key]: value };
    setCaps(next);
    setBusy(true);
    try {
      const updated = await updateScreen(screen.id, { capabilities: next });
      upsertScreen(updated);
    } catch (err: unknown) {
      setCaps(prev);
      notify.error(t('toast.failed', { reason: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  };

  const saveApp = async (nextId: string): Promise<void> => {
    const prev = appId;
    setAppId(nextId);
    setBusy(true);
    try {
      const updated = await bindKioskAppToScreen(
        screen.id,
        nextId === '' ? null : nextId,
      );
      upsertScreen(updated);
      notify.success(t('toast.saved'));
    } catch (err: unknown) {
      setAppId(prev);
      notify.error(t('toast.failed', { reason: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <CollapsibleSection
      title={t('title')}
      icon={Store}
      description={t('description')}
      defaultOpen={false}
      testId="settings-section-kiosk"
    >
      <div className="space-y-4">
        <FormField label={t('deviceKind.label')} hint={t('deviceKind.hint')}>
          {(p) => (
            <select
              {...p}
              className={SELECT_CLASS}
              value={deviceKind}
              disabled={busy}
              onChange={(e) =>
                void saveDeviceKind(e.target.value as ScreenDeviceKind)
              }
            >
              <option value={ScreenDeviceKind.DISPLAY}>
                {t('deviceKind.display')}
              </option>
              <option value={ScreenDeviceKind.KIOSK}>
                {t('deviceKind.kiosk')}
              </option>
            </select>
          )}
        </FormField>

        {isKiosk && (
          <>
            <FormField label={t('app.label')} hint={t('app.hint')}>
              {(p) => (
                <select
                  {...p}
                  className={SELECT_CLASS}
                  value={appId}
                  disabled={busy}
                  onChange={(e) => void saveApp(e.target.value)}
                >
                  <option value="">{t('app.none')}</option>
                  {(apps ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              )}
            </FormField>

            <div>
              <p className="text-sm font-medium text-text-secondary">
                {t('capabilities.label')}
              </p>
              <p className="mb-2 text-xs text-text-tertiary">
                {t('capabilities.hint')}
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {KIOSK_CAPABILITY_KEYS.map((key) => (
                  <label
                    key={key}
                    className="flex items-center justify-between gap-3 rounded-md border border-border bg-bg-secondary px-3 py-2"
                  >
                    <span className="text-sm text-text-primary">
                      {t(`capabilities.keys.${key}`)}
                    </span>
                    <Switch
                      checked={caps[key] ?? false}
                      onCheckedChange={(v) => void toggleCapability(key, v)}
                      label={t(`capabilities.keys.${key}`)}
                      disabled={busy}
                    />
                  </label>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </CollapsibleSection>
  );
}
