import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Auto-hiding disconnect control for the player. A paired signage display
 * normally has no on-screen way to leave its screen except the hidden
 * `Ctrl+Shift+U` shortcut — useless on a keyboard-less TV / stick. This button
 * gives touch / mouse / remote-OK users the SAME escape hatch.
 *
 * Two modes, selected by {@link DisconnectButtonProps.pinRequired}:
 *
 *  - PIN NOT required (default) — ⚠️ LOCAL-ONLY, makes ZERO network calls.
 *    The action is purely client-side: clear this device's stored token /
 *    screen / config and return to the pairing screen (exactly what
 *    `Ctrl+Shift+U` does). It deliberately does NOT call any HTTP endpoint or
 *    emit any socket message:
 *      - a network unpair would hit the player-api with a token the operator is
 *        trying to drop; a 401 there re-trips the WS auth-rejection
 *        circuit-breaker / reconnect loop (the very loop the breaker exists to
 *        stop);
 *      - server-side revoke is NOT this control's job — that boundary stays with
 *        the dashboard (`unlock` / `rotate token` / `release`) + token TTL. A
 *        local disconnect frees THIS browser; it does not invalidate the token
 *        server-side. (See plans/pairing-redesign-2026-06.md §7 honesty note.)
 *
 *  - PIN required (org set a disconnect PIN; `config.disconnectPinRequired`) —
 *    the confirm step collects a 4..8 digit numeric PIN and verifies it via the
 *    injected {@link DisconnectButtonProps.verifyPin} (POST
 *    /v1/player/verify-disconnect-pin) BEFORE running the local unpair. The PIN
 *    verify is the ONLY network call and only on the disconnect action — it must
 *    NOT touch the socket / reconnect path. The plaintext PIN is never persisted
 *    device-side (it lives in transient component state, cleared after submit).
 *    A correct PIN (200 `{ ok:true }`) runs the SAME local unpair path; a wrong
 *    PIN (403) shows a brief "wrong PIN" error and stays paired so the operator
 *    can retry (the server caps attempts).
 *
 * Either way the LOCAL unpair itself is the same `clearAllPlayerState()` +
 * `onUnpair()` path PlayerView wires for `Ctrl+Shift+U`; this component never
 * touches storage, the API client, or the socket directly — the caller owns
 * that wiring (and injects {@link verifyPin}, so this file imports no network
 * layer).
 *
 * UX mirrors {@link FullscreenToggle}: auto-hide after {@link HIDE_DELAY_MS} of
 * inactivity (never burns into a 24/7 screen), reveal on any pointer/key
 * activity, full listener cleanup on unmount. Rendered bottom-LEFT (the
 * fullscreen button owns bottom-RIGHT). Unlike fullscreen it does NOT retire
 * after one use — an operator may need to re-arm it.
 *
 * A two-step confirm guards against an accidental tap unpairing a live screen:
 * the first activation arms a "Confirm disconnect?" state that auto-disarms
 * after {@link CONFIRM_WINDOW_MS}; only a second activation while armed runs the
 * local disconnect (or, when a PIN is required, opens the PIN entry).
 */

const HIDE_DELAY_MS = 3000;
const CONFIRM_WINDOW_MS = 4000;

const PIN_MIN_LENGTH = 4;
const PIN_MAX_LENGTH = 8;
const PIN_DIGITS_RE = /^[0-9]{4,8}$/;

export interface DisconnectButtonProps {
  /**
   * The LOCAL unpair action. Must be the same path as the `Ctrl+Shift+U`
   * handler (`clearAllPlayerState()` + `onUnpair()`) — purely local, no
   * network. The caller owns that wiring; this component never touches storage,
   * the API client, or the socket directly.
   */
  onDisconnect: () => void;
  /**
   * When true, the org has set a disconnect PIN: the confirm step collects a
   * 4..8 digit PIN and {@link verifyPin} must resolve before {@link
   * onDisconnect} runs. Defaults to false (LOCAL-ONLY immediate unpair).
   * Sourced from `config.disconnectPinRequired`.
   */
  pinRequired?: boolean;
  /**
   * Verify the entered PIN with the server before unpairing. Resolves when the
   * PIN is accepted (server 200 `{ ok:true }`, including the org-has-no-PIN
   * no-op); REJECTS otherwise — the error's `status` (when present) drives the
   * message (403 → wrong PIN, 429 → too many attempts). Only invoked when
   * {@link pinRequired} is true. The caller wires this to
   * `verifyDisconnectPin(pin)`; this component never imports the API client.
   */
  verifyPin?: (pin: string) => Promise<unknown>;
}

interface ErrorWithStatus {
  status: number;
}

function hasStatus(error: unknown): error is ErrorWithStatus {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof (error as { status: unknown }).status === 'number'
  );
}

function messageForVerifyError(error: unknown): string {
  if (hasStatus(error)) {
    if (error.status === 403) return 'Wrong PIN. Try again.';
    if (error.status === 429) return 'Too many attempts. Wait a moment.';
    if (error.status === 401) return 'Session expired. Reload the screen.';
  }
  return 'Could not verify PIN. Check the connection.';
}

export function DisconnectButton({
  onDisconnect,
  pinRequired = false,
  verifyPin,
}: DisconnectButtonProps): JSX.Element {
  const [visible, setVisible] = useState<boolean>(true);
  const [armed, setArmed] = useState<boolean>(false);
  // PIN-entry mode (only ever entered when `pinRequired`).
  const [pinEntry, setPinEntry] = useState<boolean>(false);
  const [pin, setPin] = useState<string>('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState<boolean>(false);
  const hideTimer = useRef<number | null>(null);
  const confirmTimer = useRef<number | null>(null);
  // Guards a late verify resolution after unmount — never setState on a dead
  // component, never run a second unpair.
  const aliveRef = useRef<boolean>(true);
  const verifyingRef = useRef<boolean>(false);

  const scheduleHide = useCallback((): void => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setVisible(false), HIDE_DELAY_MS);
  }, []);

  const reveal = useCallback((): void => {
    setVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  const disarm = useCallback((): void => {
    if (confirmTimer.current !== null) {
      window.clearTimeout(confirmTimer.current);
      confirmTimer.current = null;
    }
    setArmed(false);
  }, []);

  // Leave PIN-entry mode and reset its transient state — the plaintext PIN is
  // dropped here, never persisted.
  const closePinEntry = useCallback((): void => {
    setPinEntry(false);
    setPin('');
    setPinError(null);
  }, []);

  const armConfirm = useCallback((): void => {
    setArmed(true);
    if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current);
    confirmTimer.current = window.setTimeout(() => {
      confirmTimer.current = null;
      setArmed(false);
    }, CONFIRM_WINDOW_MS);
  }, []);

  const handleClick = useCallback((): void => {
    // Keep the control visible across the multi-step interaction.
    reveal();
    // While the PIN entry is open, the button does nothing — submission is
    // driven by the form. (The button is hidden in that mode anyway.)
    if (pinEntry) return;
    if (armed) {
      disarm();
      if (pinRequired) {
        // Confirmed: open the PIN entry instead of unpairing. No network yet —
        // the verify call only fires on PIN submit.
        setPinEntry(true);
        setPin('');
        setPinError(null);
        return;
      }
      // LOCAL-ONLY: hand straight to the same clear-state + return-to-pairing
      // path as Ctrl+Shift+U. No fetch, no socket emit — see the file header.
      onDisconnect();
      return;
    }
    armConfirm();
  }, [armConfirm, armed, disarm, onDisconnect, pinEntry, pinRequired, reveal]);

  const submitPin = useCallback(
    (event?: { preventDefault: () => void }): void => {
      event?.preventDefault();
      reveal();
      if (verifyingRef.current) return;
      if (!PIN_DIGITS_RE.test(pin)) {
        setPinError('Enter the ' + PIN_MIN_LENGTH + '–' + PIN_MAX_LENGTH + ' digit PIN.');
        return;
      }
      if (!verifyPin) {
        // Misconfiguration safety net — without a verifier we cannot gate, so do
        // not silently unpair. Surface an error and stay paired.
        setPinError('PIN verification is unavailable.');
        return;
      }
      verifyingRef.current = true;
      setVerifying(true);
      setPinError(null);
      const submitted = pin;
      void verifyPin(submitted)
        .then(() => {
          if (!aliveRef.current) return;
          // Correct PIN (or org no-PIN no-op) → SAME local unpair path.
          closePinEntry();
          onDisconnect();
        })
        .catch((error: unknown) => {
          if (!aliveRef.current) return;
          // Wrong PIN / throttled / network — stay paired, allow retry. The
          // server caps attempts, so retry is safe here.
          setPinError(messageForVerifyError(error));
          setPin('');
        })
        .finally(() => {
          verifyingRef.current = false;
          if (aliveRef.current) setVerifying(false);
        });
    },
    [closePinEntry, onDisconnect, pin, reveal, verifyPin],
  );

  // Focus the PIN field as soon as it mounts so a remote/touch operator who
  // just opened the prompt can type immediately (replaces `autoFocus`, which
  // React warns on and the a11y lint flags).
  const focusPinInput = useCallback((node: HTMLInputElement | null): void => {
    if (node) node.focus();
  }, []);

  const onPinChange = useCallback(
    (event: { target: { value: string } }): void => {
      reveal();
      // Numeric only, capped at the max length — mirrors the server constraint.
      const digits = event.target.value.replace(/\D/g, '').slice(0, PIN_MAX_LENGTH);
      setPin(digits);
      if (pinError) setPinError(null);
    },
    [pinError, reveal],
  );

  // Reveal on any activity, then auto-hide so the control never burns in.
  useEffect(() => {
    aliveRef.current = true;
    const onActivity = (): void => reveal();
    window.addEventListener('pointermove', onActivity);
    window.addEventListener('pointerdown', onActivity);
    window.addEventListener('keydown', onActivity);
    scheduleHide();
    return () => {
      aliveRef.current = false;
      window.removeEventListener('pointermove', onActivity);
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('keydown', onActivity);
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current);
    };
  }, [reveal, scheduleHide]);

  // Hide collapses the armed state so a re-reveal always starts from
  // "Disconnect". The open PIN entry is sticky — an operator mid-typing should
  // not lose the prompt to the auto-hide; closing it is an explicit cancel.
  useEffect(() => {
    if (!visible && armed && !pinEntry) disarm();
  }, [visible, armed, pinEntry, disarm]);

  const buttonLabel = armed ? 'Confirm disconnect this screen' : 'Disconnect this screen';

  // PIN entry takes over the corner: a small panel with a numeric input. Shown
  // only when a PIN is required and the confirm step opened it.
  if (pinEntry) {
    return (
      <form
        onSubmit={submitPin}
        data-testid="player-disconnect-pin-form"
        aria-label="Enter disconnect PIN"
        style={{
          position: 'fixed',
          bottom: '0.75rem',
          left: '0.75rem',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.5rem',
          width: '15rem',
          padding: '0.85rem',
          borderRadius: '0.5rem',
          border: '1px solid rgba(248, 113, 113, 0.6)',
          background: 'rgba(0, 0, 0, 0.82)',
          color: '#ffffff',
          fontSize: '0.85rem',
          opacity: visible ? 1 : 0,
          transition: 'opacity 300ms ease',
          pointerEvents: visible ? 'auto' : 'none',
          zIndex: 999,
        }}
      >
        <label htmlFor="player-disconnect-pin" style={{ fontWeight: 600 }}>
          Enter disconnect PIN
        </label>
        <input
          id="player-disconnect-pin"
          data-testid="player-disconnect-pin-input"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          onChange={onPinChange}
          disabled={verifying}
          aria-invalid={pinError !== null}
          maxLength={PIN_MAX_LENGTH}
          ref={focusPinInput}
          placeholder={PIN_MIN_LENGTH + '–' + PIN_MAX_LENGTH + ' digits'}
          style={{
            height: '2.5rem',
            padding: '0 0.65rem',
            borderRadius: '0.4rem',
            border: '1px solid rgba(255, 255, 255, 0.25)',
            background: 'rgba(255, 255, 255, 0.06)',
            color: '#ffffff',
            fontSize: '1.1rem',
            letterSpacing: '0.35em',
            textAlign: 'center',
          }}
        />
        {pinError !== null && (
          <p
            data-testid="player-disconnect-pin-error"
            role="alert"
            style={{ margin: 0, color: '#fca5a5', fontSize: '0.8rem' }}
          >
            {pinError}
          </p>
        )}
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            type="submit"
            data-testid="player-disconnect-pin-submit"
            disabled={verifying || pin.length < PIN_MIN_LENGTH}
            style={{
              flex: 1,
              height: '2.4rem',
              borderRadius: '0.4rem',
              border: '1px solid rgba(248, 113, 113, 0.6)',
              background: 'rgba(127, 29, 29, 0.85)',
              color: '#ffffff',
              fontWeight: 600,
              cursor: verifying ? 'default' : 'pointer',
              opacity: verifying || pin.length < PIN_MIN_LENGTH ? 0.6 : 1,
            }}
          >
            {verifying ? 'Verifying…' : 'Disconnect'}
          </button>
          <button
            type="button"
            data-testid="player-disconnect-pin-cancel"
            onClick={closePinEntry}
            disabled={verifying}
            style={{
              flex: 1,
              height: '2.4rem',
              borderRadius: '0.4rem',
              border: '1px solid rgba(255, 255, 255, 0.25)',
              background: 'rgba(255, 255, 255, 0.06)',
              color: '#ffffff',
              fontWeight: 600,
              cursor: verifying ? 'default' : 'pointer',
            }}
          >
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={buttonLabel}
      title={buttonLabel}
      data-testid="player-disconnect-button"
      data-armed={armed ? 'true' : 'false'}
      data-pin-required={pinRequired ? 'true' : 'false'}
      style={{
        position: 'fixed',
        bottom: '0.75rem',
        left: '0.75rem',
        display: 'flex',
        height: '2.5rem',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '0.4rem',
        padding: armed ? '0 0.85rem' : '0',
        width: armed ? 'auto' : '2.5rem',
        borderRadius: '0.5rem',
        border: armed
          ? '1px solid rgba(248, 113, 113, 0.6)'
          : '1px solid rgba(255, 255, 255, 0.18)',
        background: armed ? 'rgba(127, 29, 29, 0.85)' : 'rgba(0, 0, 0, 0.55)',
        color: '#ffffff',
        fontSize: '0.85rem',
        fontWeight: 600,
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        opacity: visible ? 1 : 0,
        transition: 'opacity 300ms ease, background 150ms ease',
        pointerEvents: visible ? 'auto' : 'none',
        zIndex: 999,
      }}
    >
      <DisconnectIcon />
      {armed && <span>Confirm?</span>}
    </button>
  );
}

function DisconnectIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* Power / log-out glyph: arc + vertical stroke. */}
      <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
      <line x1="12" y1="2" x2="12" y2="12" />
    </svg>
  );
}
