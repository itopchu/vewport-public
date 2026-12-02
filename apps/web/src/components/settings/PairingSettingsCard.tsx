'use client';

import { useEffect, useState } from 'react';
import { notify } from '@/lib/notify';
import { KeyRound, Lock, ScanLine, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { OrgRole } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { getCurrentOrganization, updateOrganization } from '@/lib/organizations-api';
import { PIN_PATTERN, sanitizePin } from '@/lib/disconnect-pin';
import { primePairingFlag } from '@/hooks/usePairingPolicy';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { Badge } from '@/components/shared/badge';
import { Switch } from '@/components/shared/switch';
import { Input } from '@/components/shared/input';
import { Button } from '@/components/shared/button';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { useConfirm } from '@/components/shared/confirm-dialog';

/**
 * Workspace-DEFAULT pairing security (settings/devices restructure, ADR 175).
 *
 * This card is the org-level *default*; individual screens can override both
 * controls from their own settings ("Pairing security" on the screen's
 * settings → Advanced sub-route, {@link ScreenPairingSecurityCard}):
 *
 *  1. The workspace default **pairing lock** (`disableSelfServicePairing`):
 *     when ON, self-service pairing (pair / regenerate code / confirm) is
 *     refused for EVERYONE — owners included; an owner lifts the lock rather
 *     than walking through it (ADR 175 removed the old "restrict pairing to
 *     owners" carve-out, and that toggle's copy with it). A screen whose own
 *     pairing lock is set to Open/Locked overrides this default.
 *  2. The workspace default **disconnect PIN** (P2.4): when set, the
 *     on-device disconnect button must collect a 4..8 digit PIN and the
 *     server must verify it before a screen unpairs. The owner can SET a new
 *     PIN (we PATCH `{ disconnectPin: "1234" }` — the server stores only a
 *     bcrypt hash) or CLEAR it (PATCH `{ disconnectPin: null }`). We never
 *     receive the PIN back — only `disconnectPinRequired`, the boolean
 *     presence flag. A screen with its own PIN uses that instead.
 *
 * OWNER-only: a non-owner sees the read-only state plus an "Owner only" badge
 * and disabled controls (the API also rejects a non-OWNER PATCH with 403, so
 * this is defence-in-depth, not the only gate).
 */
export function PairingSettingsCard(): JSX.Element {
  const t = useTranslations('screens.pairing.orgSettings');
  const getErrorMessage = useErrorMessage();

  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);

  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;
  const isOwner = activeOrg?.role === OrgRole.OWNER;

  const { confirm, confirmElement } = useConfirm();

  const [lockEnabled, setLockEnabled] = useState(false);
  const [lockSaving, setLockSaving] = useState(false);
  const [pinRequired, setPinRequired] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Disconnect-PIN editor state (only meaningful while editing).
  const [pinEditing, setPinEditing] = useState(false);
  const [pinValue, setPinValue] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSaving, setPinSaving] = useState(false);
  const [pinClearing, setPinClearing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    getCurrentOrganization()
      .then((d) => {
        if (cancelled) return;
        setLockEnabled(d.disableSelfServicePairing);
        setPinRequired(d.disconnectPinRequired);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message =
          error instanceof ApiError ? error.message : getErrorMessage(error);
        setLoadError(message);
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeOrgId, getErrorMessage]);

  const handleLockToggle = async (next: boolean): Promise<void> => {
    if (!isOwner || lockSaving) return;
    const previous = lockEnabled;
    // Optimistic flip so the switch feels instant; revert on failure.
    setLockEnabled(next);
    setLockSaving(true);
    try {
      const updated = await updateOrganization({ disableSelfServicePairing: next });
      setLockEnabled(updated.disableSelfServicePairing);
      // Prime the shared policy cache so pairing affordances re-derive
      // immediately without a refetch.
      if (activeOrgId) primePairingFlag(activeOrgId, updated.disableSelfServicePairing);
      notify.success(
        updated.disableSelfServicePairing ? t('lock.toast.on') : t('lock.toast.off'),
      );
    } catch (error: unknown) {
      setLockEnabled(previous);
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('lock.toast.updateFailed', { message }));
    } finally {
      setLockSaving(false);
    }
  };

  const openPinEditor = (): void => {
    setPinValue('');
    setPinConfirm('');
    setPinError(null);
    setPinEditing(true);
  };

  const closePinEditor = (): void => {
    setPinEditing(false);
    setPinValue('');
    setPinConfirm('');
    setPinError(null);
  };

  const handleSavePin = async (): Promise<void> => {
    if (!isOwner || pinSaving) return;
    if (!PIN_PATTERN.test(pinValue)) {
      setPinError(t('pin.errors.invalid'));
      return;
    }
    if (pinValue !== pinConfirm) {
      setPinError(t('pin.errors.mismatch'));
      return;
    }
    setPinError(null);
    setPinSaving(true);
    try {
      const updated = await updateOrganization({ disconnectPin: pinValue });
      setPinRequired(updated.disconnectPinRequired);
      closePinEditor();
      notify.success(t('pin.toast.set'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      // A 422 (server rejected the digits) surfaces inline; everything else as a toast.
      if (error instanceof ApiError && error.status === 422) {
        setPinError(t('pin.errors.invalid'));
      } else {
        notify.error(t('pin.toast.updateFailed', { message }));
      }
    } finally {
      setPinSaving(false);
    }
  };

  const handleClearPin = async (): Promise<void> => {
    if (!isOwner || pinClearing) return;
    const ok = await confirm({
      title: t('pin.clearConfirm.title'),
      body: t('pin.clearConfirm.body'),
      confirmLabel: t('pin.clearConfirm.confirm'),
      destructive: true,
    });
    if (!ok) return;
    setPinClearing(true);
    try {
      // `null` clears the PIN server-side; the hash is dropped, disconnect goes
      // back to immediate (the dark-by-default behaviour).
      const updated = await updateOrganization({ disconnectPin: null });
      setPinRequired(updated.disconnectPinRequired);
      notify.success(t('pin.toast.cleared'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('pin.toast.updateFailed', { message }));
    } finally {
      setPinClearing(false);
    }
  };

  return (
    <Card data-testid="settings-pairing-card" className="lg:col-span-2">
      {confirmElement}
      <CardHeader>
        <div className="flex items-start gap-3">
          <ScanLine className="h-6 w-6 shrink-0 text-accent-primary" />
          <div className="min-w-0 flex-1">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
          {!isOwner && (
            <Badge
              tone="neutral"
              size="sm"
              className="shrink-0"
              icon={<Lock className="h-3.5 w-3.5" />}
            >
              {t('ownerOnlyBadge')}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center py-6">
            <LoadingSpinner size={20} label={t('loading')} />
          </div>
        ) : loadError ? (
          <p className="text-sm text-status-error" role="alert">
            {t('loadError', { message: loadError })}
          </p>
        ) : (
          <>
            {/* ADR 175 — the workspace-default pairing lock. Replaces the
                former "restrict pairing to owners" toggle (P2.3): the lock now
                refuses pairing for EVERYONE by default, and screens override
                it via their own tri-state pairing lock. */}
            <div className="flex items-start justify-between gap-4 rounded-md border border-border bg-bg-elevated p-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-text-primary">
                  {t('lock.label')}
                </p>
                <p className="mt-1 text-sm text-text-secondary">{t('lock.hint')}</p>
              </div>
              <Switch
                checked={lockEnabled}
                onCheckedChange={(next) => void handleLockToggle(next)}
                disabled={!isOwner || lockSaving}
                label={t('lock.label')}
                data-testid="pairing-lock-default-switch"
              />
            </div>

            {/* P2.4 — the workspace-default disconnect PIN. */}
            <div className="rounded-md border border-border bg-bg-elevated p-4">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 shrink-0 text-text-secondary" />
                    <p className="text-sm font-medium text-text-primary">
                      {t('pin.label')}
                    </p>
                    {pinRequired && (
                      <Badge
                        tone="success"
                        size="sm"
                        icon={<ShieldCheck className="h-3.5 w-3.5" />}
                        data-testid="disconnect-pin-status"
                      >
                        {t('pin.statusSet')}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-text-secondary">{t('pin.hint')}</p>
                </div>

                {!pinEditing && (
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={openPinEditor}
                      disabled={!isOwner || pinClearing}
                      data-testid="disconnect-pin-edit"
                    >
                      {pinRequired ? t('pin.actions.change') : t('pin.actions.set')}
                    </Button>
                    {pinRequired && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleClearPin()}
                        disabled={!isOwner || pinClearing}
                        data-testid="disconnect-pin-clear"
                      >
                        {pinClearing ? t('pin.actions.clearing') : t('pin.actions.clear')}
                      </Button>
                    )}
                  </div>
                )}
              </div>

              {pinEditing && (
                <div className="mt-4 space-y-4" data-testid="disconnect-pin-editor">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="disconnect-pin-input"
                      className="block text-sm font-medium text-text-secondary"
                    >
                      {t('pin.field.newLabel')}
                    </label>
                    <Input
                      id="disconnect-pin-input"
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={8}
                      value={pinValue}
                      error={Boolean(pinError)}
                      placeholder={t('pin.field.placeholder')}
                      onChange={(e) => {
                        setPinValue(sanitizePin(e.target.value));
                        if (pinError) setPinError(null);
                      }}
                      disabled={pinSaving}
                      data-testid="disconnect-pin-input"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="disconnect-pin-confirm"
                      className="block text-sm font-medium text-text-secondary"
                    >
                      {t('pin.field.confirmLabel')}
                    </label>
                    <Input
                      id="disconnect-pin-confirm"
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={8}
                      value={pinConfirm}
                      error={Boolean(pinError)}
                      placeholder={t('pin.field.placeholder')}
                      onChange={(e) => {
                        setPinConfirm(sanitizePin(e.target.value));
                        if (pinError) setPinError(null);
                      }}
                      disabled={pinSaving}
                      data-testid="disconnect-pin-confirm"
                    />
                  </div>
                  {pinError && (
                    <p className="text-sm text-status-error" role="alert">
                      {pinError}
                    </p>
                  )}
                  <p className="text-sm text-text-tertiary">{t('pin.storedNote')}</p>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => void handleSavePin()}
                      disabled={!isOwner || pinSaving}
                      data-testid="disconnect-pin-save"
                    >
                      {pinSaving ? t('pin.actions.saving') : t('pin.actions.save')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={closePinEditor}
                      disabled={pinSaving}
                      data-testid="disconnect-pin-cancel"
                    >
                      {t('pin.actions.cancel')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
