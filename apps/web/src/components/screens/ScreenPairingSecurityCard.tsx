'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import { notify } from '@/lib/notify';
import { KeyRound, Lock, ScanLine, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { OrgRole } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { PIN_PATTERN, sanitizePin } from '@/lib/disconnect-pin';
import { updateScreen } from '@/lib/screens-api';
import { useScreensStore } from '@/stores/screensStore';
import { useScreenDetail } from '@/components/screens/ScreenDetailProvider';
import { CollapsibleSection } from '@/components/shared/collapsible-section';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { useConfirm } from '@/components/shared/confirm-dialog';

/**
 * The three positions of the per-screen pairing lock, as select values.
 * They map onto the wire tri-state (`pairingLocked` on the screen PATCH):
 * `inherit` → null, `locked` → true, `open` → false.
 */
type PairingLockChoice = 'inherit' | 'locked' | 'open';

const LOCK_CHOICES: readonly PairingLockChoice[] = ['inherit', 'locked', 'open'];

function lockChoiceOf(value: boolean | null | undefined): PairingLockChoice {
  if (value === true) return 'locked';
  if (value === false) return 'open';
  // null AND undefined both read as inherit — `undefined` covers payloads
  // minted before the column existed, exactly like `forceFullscreen`.
  return 'inherit';
}

const LOCK_PATCH: Record<PairingLockChoice, boolean | null> = {
  inherit: null,
  locked: true,
  open: false,
};

/**
 * Pairing security — `/screens/<slug>/settings/advanced`.
 *
 * The per-screen override of the workspace-default pairing security
 * (Settings → Devices). Two controls, both PATCHing `/screens/:id` exactly
 * like `forceFullscreen` does:
 *
 *  1. The tri-state **pairing lock** (`pairingLocked`): Inherit workspace
 *     default (null) / Locked (true — pairing and re-pairing blocked for this
 *     screen) / Open (false — pairing allowed even while the workspace
 *     default restricts it). Committed immediately on change (optimistic,
 *     reverted on failure) — matching the org card's toggle behaviour, not
 *     the dirty-gated Save of the display form, so the security state is
 *     never left half-applied behind an unpressed Save button.
 *  2. The per-screen **disconnect PIN** (`disconnectPin`): a 4..8 digit
 *     string SETS it, `null` CLEARS it (falling back to the workspace-default
 *     PIN). The server stores only the hash; we only ever receive the has-PIN
 *     boolean (`disconnectPinSet`) — a stored PIN is NEVER displayed, the UI
 *     shows only "PIN set".
 *
 * OWNER-only, like the org card: the API's screen PATCH gate is FIELD-level
 * (ADR 175 — the mere presence of `pairingLocked`/`disconnectPin` requires
 * OWNER), so a non-owner sees the read-only state, an "Owner only" badge and
 * disabled controls. Defence-in-depth — the server 403 is the real gate.
 */
export function ScreenPairingSecurityCard(): JSX.Element {
  const t = useTranslations('screens');
  // Reuses the org card's "Owner only" badge string so the two surfaces can
  // never drift apart terminologically.
  const tOrg = useTranslations('screens.pairing.orgSettings');
  const getErrorMessage = useErrorMessage();
  const { screen } = useScreenDetail();

  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);
  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;
  const isOwner = activeOrg?.role === OrgRole.OWNER;

  const { confirm, confirmElement } = useConfirm();

  // --- pairing lock (tri-state) ------------------------------------------
  const [lockChoice, setLockChoice] = useState<PairingLockChoice>(
    lockChoiceOf(screen.pairingLocked),
  );
  const [lockSaving, setLockSaving] = useState(false);

  // --- per-screen disconnect PIN -----------------------------------------
  const [pinSet, setPinSet] = useState(Boolean(screen.disconnectPinSet));
  const [pinEditing, setPinEditing] = useState(false);
  const [pinValue, setPinValue] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSaving, setPinSaving] = useState(false);
  const [pinClearing, setPinClearing] = useState(false);

  // Re-seed when the SERVER's copy of the fields this card owns changes.
  // Keyed on the VALUES, never the `screen` identity — heartbeat-driven
  // `screen:status` pushes mint a fresh object on every beat (same reasoning
  // as ScreenDisplaySettingsCard's reset effect).
  useEffect(() => {
    setLockChoice(lockChoiceOf(screen.pairingLocked));
    setPinSet(Boolean(screen.disconnectPinSet));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen.id, screen.pairingLocked, screen.disconnectPinSet]);

  const handleLockChange = async (event: ChangeEvent<HTMLSelectElement>): Promise<void> => {
    const raw = event.target.value;
    const next = LOCK_CHOICES.find((c) => c === raw);
    if (!next || !isOwner || lockSaving || next === lockChoice) return;
    const previous = lockChoice;
    // Optimistic pick so the select feels instant; revert on failure.
    setLockChoice(next);
    setLockSaving(true);
    try {
      const updated = await updateScreen(screen.id, { pairingLocked: LOCK_PATCH[next] });
      useScreensStore.getState().upsertScreen(updated);
      setLockChoice(lockChoiceOf(updated.pairingLocked));
      notify.success(t('detail.settings.pairingSecurity.lock.toast.saved'));
    } catch (error: unknown) {
      setLockChoice(previous);
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('detail.settings.pairingSecurity.lock.toast.updateFailed', { message }));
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
      setPinError(t('detail.settings.pairingSecurity.pin.errors.invalid'));
      return;
    }
    if (pinValue !== pinConfirm) {
      setPinError(t('detail.settings.pairingSecurity.pin.errors.mismatch'));
      return;
    }
    setPinError(null);
    setPinSaving(true);
    try {
      const updated = await updateScreen(screen.id, { disconnectPin: pinValue });
      useScreensStore.getState().upsertScreen(updated);
      setPinSet(Boolean(updated.disconnectPinSet));
      closePinEditor();
      notify.success(t('detail.settings.pairingSecurity.pin.toast.set'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      // A 422 (server rejected the digits) surfaces inline; everything else as a toast.
      if (error instanceof ApiError && error.status === 422) {
        setPinError(t('detail.settings.pairingSecurity.pin.errors.invalid'));
      } else {
        notify.error(t('detail.settings.pairingSecurity.pin.toast.updateFailed', { message }));
      }
    } finally {
      setPinSaving(false);
    }
  };

  const handleClearPin = async (): Promise<void> => {
    if (!isOwner || pinClearing) return;
    const ok = await confirm({
      title: t('detail.settings.pairingSecurity.pin.clearConfirm.title'),
      body: t('detail.settings.pairingSecurity.pin.clearConfirm.body'),
      confirmLabel: t('detail.settings.pairingSecurity.pin.clearConfirm.confirm'),
      destructive: true,
    });
    if (!ok) return;
    setPinClearing(true);
    try {
      // `null` clears the per-screen PIN; the screen falls back to the
      // workspace-default disconnect PIN (or one-tap disconnect if none).
      const updated = await updateScreen(screen.id, { disconnectPin: null });
      useScreensStore.getState().upsertScreen(updated);
      setPinSet(Boolean(updated.disconnectPinSet));
      notify.success(t('detail.settings.pairingSecurity.pin.toast.cleared'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('detail.settings.pairingSecurity.pin.toast.updateFailed', { message }));
    } finally {
      setPinClearing(false);
    }
  };

  return (
    <CollapsibleSection
      title={t('detail.settings.sections.pairingSecurity')}
      icon={ScanLine}
      description={t('detail.settings.pairingSecurity.description')}
      defaultOpen
      testId="settings-section-pairing-security"
    >
      {confirmElement}
      <div className="space-y-4">
        {!isOwner && (
          <Badge
            tone="neutral"
            size="sm"
            icon={<Lock className="h-3.5 w-3.5" />}
            data-testid="screen-pairing-owner-only"
          >
            {tOrg('ownerOnlyBadge')}
          </Badge>
        )}

        {/* Tri-state pairing lock */}
        <div className="space-y-1.5">
          <label
            htmlFor="screen-pairing-lock"
            className="block text-sm font-medium text-text-secondary"
          >
            {t('detail.settings.pairingSecurity.lock.label')}
          </label>
          <Select
            id="screen-pairing-lock"
            value={lockChoice}
            onChange={(e) => void handleLockChange(e)}
            disabled={!isOwner || lockSaving}
            data-testid="screen-pairing-lock-select"
          >
            <option value="inherit">
              {t('detail.settings.pairingSecurity.lock.options.inherit')}
            </option>
            <option value="locked">
              {t('detail.settings.pairingSecurity.lock.options.locked')}
            </option>
            <option value="open">
              {t('detail.settings.pairingSecurity.lock.options.open')}
            </option>
          </Select>
          <p className="text-xs text-text-tertiary">
            {t('detail.settings.pairingSecurity.lock.hint')}
          </p>
        </div>

        {/* Per-screen disconnect PIN */}
        <div className="rounded-md border border-border bg-bg-elevated p-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 shrink-0 text-text-secondary" />
                <p className="text-sm font-medium text-text-primary">
                  {t('detail.settings.pairingSecurity.pin.label')}
                </p>
                {pinSet && (
                  <Badge
                    tone="success"
                    size="sm"
                    icon={<ShieldCheck className="h-3.5 w-3.5" />}
                    data-testid="screen-disconnect-pin-status"
                  >
                    {t('detail.settings.pairingSecurity.pin.statusSet')}
                  </Badge>
                )}
              </div>
              <p className="mt-1 text-sm text-text-secondary">
                {t('detail.settings.pairingSecurity.pin.hint')}
              </p>
            </div>

            {!pinEditing && (
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={openPinEditor}
                  disabled={!isOwner || pinClearing}
                  data-testid="screen-disconnect-pin-edit"
                >
                  {pinSet
                    ? t('detail.settings.pairingSecurity.pin.actions.change')
                    : t('detail.settings.pairingSecurity.pin.actions.set')}
                </Button>
                {pinSet && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleClearPin()}
                    disabled={!isOwner || pinClearing}
                    data-testid="screen-disconnect-pin-clear"
                  >
                    {pinClearing
                      ? t('detail.settings.pairingSecurity.pin.actions.clearing')
                      : t('detail.settings.pairingSecurity.pin.actions.clear')}
                  </Button>
                )}
              </div>
            )}
          </div>

          {pinEditing && (
            <div className="mt-4 space-y-4" data-testid="screen-disconnect-pin-editor">
              <div className="space-y-1.5">
                <label
                  htmlFor="screen-disconnect-pin-input"
                  className="block text-sm font-medium text-text-secondary"
                >
                  {t('detail.settings.pairingSecurity.pin.field.newLabel')}
                </label>
                <Input
                  id="screen-disconnect-pin-input"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={8}
                  value={pinValue}
                  error={Boolean(pinError)}
                  placeholder={t('detail.settings.pairingSecurity.pin.field.placeholder')}
                  onChange={(e) => {
                    setPinValue(sanitizePin(e.target.value));
                    if (pinError) setPinError(null);
                  }}
                  disabled={pinSaving}
                  data-testid="screen-disconnect-pin-input"
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="screen-disconnect-pin-confirm"
                  className="block text-sm font-medium text-text-secondary"
                >
                  {t('detail.settings.pairingSecurity.pin.field.confirmLabel')}
                </label>
                <Input
                  id="screen-disconnect-pin-confirm"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={8}
                  value={pinConfirm}
                  error={Boolean(pinError)}
                  placeholder={t('detail.settings.pairingSecurity.pin.field.placeholder')}
                  onChange={(e) => {
                    setPinConfirm(sanitizePin(e.target.value));
                    if (pinError) setPinError(null);
                  }}
                  disabled={pinSaving}
                  data-testid="screen-disconnect-pin-confirm"
                />
              </div>
              {pinError && (
                <p className="text-sm text-status-error" role="alert">
                  {pinError}
                </p>
              )}
              <p className="text-sm text-text-tertiary">
                {t('detail.settings.pairingSecurity.pin.storedNote')}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => void handleSavePin()}
                  disabled={!isOwner || pinSaving}
                  data-testid="screen-disconnect-pin-save"
                >
                  {pinSaving
                    ? t('detail.settings.pairingSecurity.pin.actions.saving')
                    : t('detail.settings.pairingSecurity.pin.actions.save')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={closePinEditor}
                  disabled={pinSaving}
                  data-testid="screen-disconnect-pin-cancel"
                >
                  {t('detail.settings.pairingSecurity.pin.actions.cancel')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </CollapsibleSection>
  );
}
