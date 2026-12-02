import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import QRCode from 'qrcode';
import {
  ApiError,
  describeError,
  describeErrorForOperator,
  pair,
  pollPairingStatus,
  requestPairingCode,
  type DevicePairingCode,
} from '../utils/api';
import { logger } from '../utils/logger';
import { env } from '../utils/env';
import { setStoredConfig, setStoredScreen, setStoredToken } from '../utils/storage';
import { DeviceAuthPicker } from './DeviceAuthPicker';

interface PairingScreenProps {
  onPaired: () => void;
}

// Crockford base32 alphabet (server normalises on ingress, so be permissive but
// still reject obviously invalid characters up front).
// Matches the server's PAIRING_ALPHABET in `screen-token.util.ts`: digits 2–9
// plus A–H, J, K, M, N, P–Z (excludes 0, 1, I, L, O). The server normalises
// and validates on ingress, so this client filter must stay in lockstep.
const ALLOWED_CHARS = /[2-9A-HJKMNP-Z]/;

// localStorage key for the full in-flight device code (code + deviceId +
// expiresAt) so a reload RESUMES the same pairing session — the SAME code/QR on
// screen and the SAME deviceId poll — instead of minting a fresh code the
// operator would have to re-scan. An unpaired device renders the bare player URL
// (no org/screen slug), so it falls under the no-url sentinel bucket — matching
// the storage namespace's NO_URL_SENTINEL in constants.ts.
const DEVICE_CODE_KEY = 'vewport.player.__nourl__.deviceCode';

// Poll cadence while waiting for the dashboard to bind a screen.
const POLL_INTERVAL_MS = 2_000;

// Tick cadence for the visible "refreshes in {n}s" countdown on the on-screen
// code. Independent of the 2s poll loop so the seconds tick down smoothly; both
// read the same `deviceCode.expiresAt` so they never disagree about expiry.
const COUNTDOWN_TICK_MS = 1_000;

function sanitizeInput(raw: string): string {
  const upper = raw.toUpperCase();
  let out = '';
  for (const ch of upper) {
    if (ch === '-') continue;
    if (ALLOWED_CHARS.test(ch) && out.length < 6) {
      out += ch;
    }
  }
  return out;
}

function formatDisplay(code: string): string {
  if (code.length <= 3) return code;
  return code.slice(0, 3) + '-' + code.slice(3, 6);
}

function isCodeExpired(value: DevicePairingCode): boolean {
  const t = new Date(value.expiresAt).getTime();
  return Number.isNaN(t) || Date.now() >= t;
}

// Whole seconds left before the code expires, clamped at 0. NaN expiry (a
// malformed stored value) is treated as already-expired (0) so the UI never
// shows a bogus countdown — the poll loop re-requests a fresh code at 0.
function secondsUntilExpiry(value: DevicePairingCode, nowMs: number): number {
  const t = new Date(value.expiresAt).getTime();
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.ceil((t - nowMs) / 1000));
}

function readStoredDeviceCode(): DevicePairingCode | null {
  try {
    const raw = window.localStorage.getItem(DEVICE_CODE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DevicePairingCode>;
    if (
      typeof parsed?.code === 'string' &&
      typeof parsed?.deviceId === 'string' &&
      typeof parsed?.expiresAt === 'string'
    ) {
      return { code: parsed.code, deviceId: parsed.deviceId, expiresAt: parsed.expiresAt };
    }
    return null;
  } catch {
    return null;
  }
}

function writeStoredDeviceCode(value: DevicePairingCode): void {
  try {
    window.localStorage.setItem(DEVICE_CODE_KEY, JSON.stringify(value));
  } catch {
    // localStorage blocked/full — non-fatal; the in-memory code still drives
    // this session's poll, only resume-after-reload is lost.
  }
}

function clearStoredDeviceCode(): void {
  try {
    window.localStorage.removeItem(DEVICE_CODE_KEY);
  } catch {
    // ignore
  }
}

export function PairingScreen({ onPaired }: PairingScreenProps): JSX.Element {
  // --- Device-initiated flow state (the default add-first-then-scan path) ---
  const [deviceCode, setDeviceCode] = useState<DevicePairingCode | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  // PLAIN-LANGUAGE only (mode 4). `describeError` returns `err.message`
  // verbatim and a NETWORK_ERROR carries whatever fetch threw — "Failed to
  // fetch" in Chromium — which is a technical string on a screen a business's
  // customers can see. The raw text is kept separately, logged always and
  // painted only under the debug build flag.
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [deviceErrorRaw, setDeviceErrorRaw] = useState<string | null>(null);
  /**
   * A2/A11 field diagnostics: has ANY call to the API host answered? `null`
   * before the first attempt resolves. Derived from the calls the pairing flow
   * already makes (the code mint + the 2s status poll) rather than a separate
   * probe, so it costs nothing and can never disagree with them. A 4xx counts
   * as REACHABLE — the server answered; only a transport failure does not.
   */
  const [apiReachable, setApiReachable] = useState<boolean | null>(null);
  // P2.1 mutual-confirmation phase 1: the glanceable phrase the operator must
  // match in their dashboard before the bind completes. Non-null ONLY while the
  // server keeps returning `{ paired:false, verifying:true, phrase }` for this
  // deviceId (i.e. only when PAIRING_REQUIRE_CONFIRMATION is on). With the flag
  // off the device jumps straight from code → `paired:true` and this stays null.
  const [verifyPhrase, setVerifyPhrase] = useState<string | null>(null);
  // Drives the visible "refreshes in {n}s" countdown. Ticked once a second by a
  // dedicated interval (below) and read against `deviceCode.expiresAt`; it never
  // re-requests on its own — the existing poll loop owns the re-roll at expiry.
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // --- Legacy manual-entry fallback state (kept behind a toggle) ---
  const [showLegacy, setShowLegacy] = useState<boolean>(false);
  // --- Device-auth choose-on-TV (I-38): set when the pairing-status poll
  // delivers a device-claim session (an operator approved THIS display's code
  // at /activate). While non-null the on-screen picker replaces the code. ---
  const [deviceAuthClaim, setDeviceAuthClaim] = useState<{
    sessionToken: string;
    organizationName: string;
  } | null>(null);
  const [code, setCode] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isNetworkError, setIsNetworkError] = useState<boolean>(false);

  const pairedRef = useRef<boolean>(false);

  const persistAndFinish = useCallback(
    (token: string, screen: Parameters<typeof setStoredScreen>[0], config: Parameters<typeof setStoredConfig>[0]): void => {
      if (pairedRef.current) return;
      pairedRef.current = true;
      setStoredToken(token);
      setStoredScreen(screen);
      setStoredConfig(config);
      // The device bound on a bare token-only URL (no slug). resolveInitialToken
      // skips the slug-wipe when urlSlug is null, and api.ts omits the
      // X-Screen-Slug header so ScreenTokenGuard falls back to token-only auth —
      // so NO post-bind redirect is needed; onPaired() boots the player in place.
      clearStoredDeviceCode();
      onPaired();
    },
    [onPaired],
  );

  // ---------------------------------------------------------------------------
  // Device-initiated pairing: request (or resume) a code, then poll for the
  // dashboard to bind a screen. Re-requests a fresh code when the current one
  // expires while still unpaired.
  // ---------------------------------------------------------------------------
  // Mint a brand-new code (the fresh path: first run, expiry, or a dead handle).
  // Always clears any stale verification phrase: a new code resolves to a new
  // deviceId, so a phrase tied to the OLD deviceId can never apply.
  const requestCode = useCallback(async (): Promise<void> => {
    setDeviceError(null);
    setDeviceErrorRaw(null);
    setVerifyPhrase(null);
    try {
      const issued = await requestPairingCode();
      setDeviceCode(issued);
      writeStoredDeviceCode(issued);
      setApiReachable(true);
    } catch (error: unknown) {
      const raw = describeError(error);
      // Always logged (and so reaches Sentry via the leveled logger); painted
      // only in plain language.
      logger.error('[sc-player] pairing-code request failed: ' + raw);
      setDeviceError(describeErrorForOperator(error));
      setDeviceErrorRaw(raw);
      // A transport failure means the host never answered; anything else is
      // an answer, so the network path itself is fine.
      setApiReachable(
        !(
          error instanceof ApiError &&
          (error.code === 'NETWORK_ERROR' || error.status === 0)
        ),
      );
    }
  }, []);

  useEffect(() => {
    if (showLegacy || deviceAuthClaim || deviceCode) return;
    // Resume the SAME session after a reload: if a non-expired code is still
    // stored, re-show its code + QR and let the poll loop pick up any claim the
    // dashboard already stashed (so a mid-pairing reload doesn't force a re-scan,
    // and an already-bound device pairs on the first tick). Only mint a fresh
    // code when there's nothing valid to resume. Re-requests on expiry happen in
    // the poll loop.
    const stored = readStoredDeviceCode();
    if (stored && !isCodeExpired(stored)) {
      setDeviceCode(stored);
      return;
    }
    void requestCode();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showLegacy, deviceAuthClaim]);

  // Generate the on-device QR locally; there is no network round-trip for it.
  // Payload: the dashboard CLAIM deep link (`<portal>/claim?code=XXXXXX`) so a
  // phone's NATIVE camera opens the claim page directly — sign in, tap a
  // screen, done. The dashboard's in-app scanner still works: its extractor
  // pulls the `code=` param out of the URL. Only when no portal origin can be
  // resolved (mis-derived self-host config) does the QR fall back to the bare
  // code, which the in-app scanner alone understands.
  useEffect(() => {
    if (!deviceCode) {
      setQrDataUrl(null);
      return;
    }
    let active = true;
    const raw = deviceCode.code.replace(/-/g, '').toUpperCase();
    const payload =
      env.portalOrigin.length > 0
        ? env.portalOrigin + '/claim?code=' + raw
        : raw;
    QRCode.toDataURL(payload, {
      width: 260,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#ffffff' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [deviceCode]);

  // Once-a-second ticker. Drives BOTH the on-screen code's "refreshes in {n}s"
  // countdown and the local-time readout in the field-diagnostics line, so it
  // runs in every view rather than only while a code is shown. It does NOT
  // re-request the code — the poll loop already re-rolls at expiry, so wiring
  // the countdown here avoids a double-fetch. Re-armed (and re-based) whenever
  // the code or the view changes; cleared on unmount so no timer leaks.
  useEffect(() => {
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, COUNTDOWN_TICK_MS);
    return () => {
      window.clearInterval(id);
    };
  }, [showLegacy, deviceCode]);

  // Poll loop: every ~2s ask whether a dashboard has bound this device, and
  // re-request a fresh code once the current one has expired.
  useEffect(() => {
    if (showLegacy || deviceAuthClaim || !deviceCode) return;
    let stopped = false;
    const controller = new AbortController();
    // Phase-1 latch for THIS deviceCode session (a fresh code re-runs the effect
    // and resets it). Once the server has shown us a `verifying:true` phrase, a
    // later poll returning the bare `{ paired:false }` means the phrase EXPIRED
    // server-side (the `devphrase:<deviceId>` getdel TTL lapsed without a
    // confirm) — the deviceId's code is also consumed, so we must mint a fresh
    // code rather than poll a dead handle forever.
    let sawVerifying = false;

    const tick = async (): Promise<void> => {
      if (stopped || pairedRef.current) return;

      // Refresh an expired code so a long-idle screen always shows a live one.
      // (Skip while verifying: the on-screen code is already consumed and the
      // operator is mid-confirm — the phrase carries its own server-side TTL and
      // phrase-expiry is handled below, so we must not yank the code out from
      // under an in-flight confirmation.)
      if (!sawVerifying && Date.now() >= new Date(deviceCode.expiresAt).getTime()) {
        await requestCode();
        return;
      }

      try {
        const status = await pollPairingStatus(deviceCode.deviceId, controller.signal);
        if (stopped) return;
        setApiReachable(true);
        if (status.paired) {
          persistAndFinish(status.token, status.screen, status.config);
          return;
        }
        // Phase 1 (mutual confirm, flag ON): the operator scanned the code; the
        // server stashed a phrase and now PEEKs it back on every poll. Show it
        // PROMINENTLY and keep polling — the bind completes when the operator
        // confirms it matches in their dashboard (→ `paired:true` above).
        if ('verifying' in status && status.verifying) {
          sawVerifying = true;
          setVerifyPhrase(status.phrase);
          return;
        }
        // Device-auth choose-on-TV (I-38): an operator approved THIS device's
        // code at /activate. The session token arrives EXACTLY once — hold it
        // in memory only and switch to the on-screen picker. The code was
        // consumed server-side; leaving the picker mints a fresh one.
        if ('chooseOnDevice' in status && status.chooseOnDevice) {
          setDeviceAuthClaim({
            sessionToken: status.sessionToken,
            organizationName: status.organizationName,
          });
          return;
        }
        // Bare `{ paired:false }`. If we had ALREADY seen the phrase, it has now
        // expired server-side → re-request a fresh code (which also clears the
        // stale phrase). Otherwise we're still in plain "waiting for the operator
        // to scan" — keep the code on screen and keep polling.
        if (sawVerifying) {
          await requestCode();
          return;
        }
      } catch (error: unknown) {
        // A 4xx (e.g. the deviceId expired server-side) means the claim window
        // is gone — re-request a fresh code rather than polling a dead handle.
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          if (!stopped) setApiReachable(true);
          if (!stopped) await requestCode();
          return;
        }
        // Network blips are swallowed; the next tick retries. They DO move the
        // reachability line so a "the code won't generate" support call has
        // something concrete on screen.
        if (
          !stopped &&
          error instanceof ApiError &&
          (error.code === 'NETWORK_ERROR' || error.status === 0)
        ) {
          setApiReachable(false);
        }
      }
    };

    const id = window.setInterval(() => {
      void tick();
    }, POLL_INTERVAL_MS);
    // Fire once immediately so a reload that resumes an already-bound device
    // doesn't wait a full interval.
    void tick();

    return () => {
      stopped = true;
      controller.abort();
      window.clearInterval(id);
    };
  }, [showLegacy, deviceAuthClaim, deviceCode, requestCode, persistAndFinish]);

  // ---------------------------------------------------------------------------
  // Legacy manual-entry + ?code= fallback (operator-shows-code path). Kept so
  // keyboard-less devices that read the dashboard's ?code= deep link still pair.
  // ---------------------------------------------------------------------------
  const canSubmit = useMemo<boolean>(
    () => code.length === 6 && !submitting,
    [code, submitting],
  );

  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setCode(sanitizeInput(event.target.value));
    setErrorMessage(null);
    setDeviceErrorRaw(null);
    setIsNetworkError(false);
  }, []);

  const performSubmit = useCallback(
    async (overrideCode?: string): Promise<void> => {
      const submitCode = overrideCode ?? code;
      if (submitCode.length !== 6) return;
      setSubmitting(true);
      setErrorMessage(null);
      setDeviceErrorRaw(null);
      setIsNetworkError(false);
      try {
        const response = await pair(submitCode);
        persistAndFinish(response.token, response.screen, response.config);
      } catch (error: unknown) {
        const raw = describeError(error);
        logger.error('[sc-player] manual pairing failed: ' + raw);
        const isNetwork =
          error instanceof ApiError &&
          (error.code === 'NETWORK_ERROR' || error.status === 0);
        // Same rule as the device flow: a server-authored 4xx ("Invalid or
        // expired pairing code") is exactly what the operator needs and passes
        // through; a transport failure is translated, never painted raw.
        setErrorMessage(describeErrorForOperator(error));
        setDeviceErrorRaw(raw);
        setIsNetworkError(isNetwork);
        setApiReachable(!isNetwork);
        setSubmitting(false);
      }
    },
    [code, persistAndFinish],
  );

  // Keyboardless pairing (legacy): a screen with no keyboard can still be
  // provisioned by pointing its browser at `<player-url>/?code=XXXXXX` (the QR
  // the dashboard's legacy code view renders). Read the code once, strip it
  // from the URL so a reload can't replay it, switch to the legacy view and
  // auto-submit when it's a full valid code.
  const autoTried = useRef(false);
  useEffect(() => {
    if (autoTried.current) return;
    autoTried.current = true;
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('code') ?? params.get('pair');
    if (!raw) return;
    const sanitized = sanitizeInput(raw);
    if (sanitized.length === 0) return;
    setShowLegacy(true);
    setCode(sanitized);
    params.delete('code');
    params.delete('pair');
    const qs = params.toString();
    window.history.replaceState(
      null,
      '',
      window.location.pathname + (qs ? '?' + qs : '') + window.location.hash,
    );
    if (sanitized.length === 6) {
      void performSubmit(sanitized);
    }
  }, [performSubmit]);

  const handleSubmitClick = useCallback((): void => {
    if (!canSubmit) return;
    void performSubmit();
  }, [canSubmit, performSubmit]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Enter' && canSubmit) {
        event.preventDefault();
        void performSubmit();
      }
    },
    [canSubmit, performSubmit],
  );

  // Seconds left on the on-screen code, for the visible countdown. Recomputed
  // each `nowMs` tick; 0 means the poll loop is about to mint a fresh code.
  const secondsRemaining = deviceCode
    ? secondsUntilExpiry(deviceCode, nowMs)
    : 0;

  // A2/A3 — an installer standing at a TV has to be told WHERE to go. The
  // hostname comes from `env` (VITE_PORTAL_URL, else derived from the API
  // origin), never a literal, so a self-hosted / staging deploy names itself.
  // Empty ⇒ fall back to the generic wording rather than printing a blank.
  const portalHost = env.portalHost;

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  // Device-auth choose-on-TV (I-38): an operator approved this display's code
  // at /activate — pick the screen right here. Shares persistAndFinish with
  // both pairing flows, so a successful bind boots the player identically.
  // Leaving the picker clears the (consumed) code so a fresh one is minted.
  if (deviceAuthClaim) {
    return (
      <DeviceAuthPicker
        sessionToken={deviceAuthClaim.sessionToken}
        organizationName={deviceAuthClaim.organizationName}
        onPaired={persistAndFinish}
        onExit={() => {
          setDeviceAuthClaim(null);
          clearStoredDeviceCode();
          setDeviceCode(null);
        }}
      />
    );
  }

  if (showLegacy) {
    return (
      <main className="sc-screen">
        <div className="sc-center sc-scrollable">
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
            <h1 style={{ margin: 0, fontSize: '2rem', fontWeight: 600 }}>Pair this screen</h1>
            <p className="sc-muted" style={{ margin: 0, maxWidth: '50ch' }}>
              {portalHost.length > 0 ? (
                <>
                  Enter the 6-character code shown in your dashboard at{' '}
                  <PortalHost host={portalHost} />.
                </>
              ) : (
                'Enter the 6-character code shown in your Vewport dashboard.'
              )}
            </p>
          </div>

          <input
            type="text"
            inputMode="text"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={formatDisplay(code)}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            placeholder="XXX-XXX"
            aria-label="Pairing code"
            disabled={submitting}
            style={{
              fontSize: 'clamp(2.25rem, 9vw, 5rem)',
              letterSpacing: 'clamp(0.15rem, 1vw, 0.5rem)',
              textAlign: 'center',
              width: 'min(640px, 90vw)',
              padding: '1rem 1.5rem',
              background: 'rgba(255, 255, 255, 0.04)',
              border: '2px solid rgba(255, 255, 255, 0.12)',
              borderRadius: '0.75rem',
              fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
              fontWeight: 600,
              textTransform: 'uppercase',
            }}
          />

          <button
            type="button"
            onClick={handleSubmitClick}
            disabled={!canSubmit}
            style={{
              fontSize: '1.125rem',
              fontWeight: 600,
              padding: '0.875rem 2.5rem',
              borderRadius: '0.5rem',
              background: canSubmit ? '#265fe0' : 'rgba(255, 255, 255, 0.08)',
              color: canSubmit ? '#fff' : 'rgba(255, 255, 255, 0.35)',
              transition: 'background 150ms ease',
              cursor: canSubmit ? 'pointer' : 'not-allowed',
              minWidth: '12rem',
            }}
          >
            {submitting ? 'Pairing...' : 'Pair screen'}
          </button>

          {errorMessage !== null && (
            <div
              role="alert"
              style={{
                color: '#fca5a5',
                maxWidth: '60ch',
                textAlign: 'center',
                fontSize: '0.95rem',
              }}
            >
              <div>{errorMessage}</div>
              {isNetworkError && (
                <div className="sc-small sc-muted" style={{ marginTop: '0.25rem' }}>
                  Check your network connection and try again.
                </div>
              )}
              <RawErrorDetail raw={deviceErrorRaw} />
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowLegacy(false)}
            className="sc-small sc-muted"
            style={{
              background: 'none',
              border: 'none',
              textDecoration: 'underline',
              cursor: 'pointer',
              marginTop: '0.5rem',
            }}
          >
            Show the QR code to scan instead
          </button>

          <VersionLine />
          <FieldDiagnostics reachable={apiReachable} nowMs={nowMs} />
        </div>
      </main>
    );
  }

  // P2.1 mutual-confirmation phase 1 (PAIRING_REQUIRE_CONFIRMATION on): the
  // operator has scanned the code; the server stashed a phrase and the dashboard
  // shows the SAME phrase. The operator must verify the two match before the
  // bind completes. Render the phrase PROMINENTLY so it's legible across a room.
  // The poll loop keeps running underneath — when the operator confirms it flips
  // to `paired:true` and persistAndFinish() boots the player; if the phrase
  // expires first the poll loop re-requests a fresh code (clearing verifyPhrase,
  // which drops us back to the code view automatically).
  if (verifyPhrase !== null) {
    return (
      <main className="sc-screen">
        <div className="sc-center sc-scrollable">
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
            <h1 style={{ margin: 0, fontSize: '2rem', fontWeight: 600 }}>Confirm in your dashboard</h1>
            <p className="sc-muted" style={{ margin: 0, maxWidth: '52ch' }}>
              Check that this phrase matches the one shown in your Vewport
              dashboard, then confirm there to finish pairing.
            </p>
          </div>

          <div
            data-testid="pairing-verify-phrase"
            aria-label={'Confirmation phrase ' + verifyPhrase}
            style={{
              fontSize: 'clamp(3rem, 11vw, 7rem)',
              lineHeight: 1.05,
              letterSpacing: '0.1em',
              textAlign: 'center',
              padding: '1.5rem 2rem',
              maxWidth: '95vw',
              wordBreak: 'break-word',
              fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
              fontWeight: 700,
              textTransform: 'uppercase',
              color: '#fff',
              background: 'rgba(38, 95, 224, 0.12)',
              border: '2px solid rgba(38, 95, 224, 0.5)',
              borderRadius: '1rem',
            }}
          >
            {verifyPhrase}
          </div>

          <p
            className="sc-muted"
            aria-live="polite"
            style={{ margin: 0, fontSize: '1.1rem' }}
          >
            Waiting for you to confirm…
          </p>

          <VersionLine />
          <FieldDiagnostics reachable={apiReachable} nowMs={nowMs} />
        </div>
      </main>
    );
  }

  // Default: device shows its own code + QR. ONE code serves every path —
  // phone scan (QR → /claim), dashboard scan/type (Add screen), and
  // choose-on-TV (the same code entered at /activate, I-38).
  return (
    <main className="sc-screen">
      <div className="sc-center sc-scrollable">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
          <h1 style={{ margin: 0, fontSize: 'clamp(1.4rem, 4vw, 2rem)', fontWeight: 600 }}>
            Add this screen
          </h1>
          <p className="sc-muted" style={{ margin: 0, maxWidth: '52ch' }}>
            {portalHost.length > 0 ? (
              <>
                Scan the QR with your phone&apos;s camera — or go to{' '}
                <PortalHost host={portalHost + '/activate'} /> and enter this
                code to choose a screen right here.
              </>
            ) : (
              'Scan this code in your Vewport dashboard to add this screen.'
            )}
          </p>
        </div>

        {deviceCode ? (
          <>
            <div
              style={{
                fontSize: 'clamp(2.25rem, 9vw, 5rem)',
                letterSpacing: 'clamp(0.15rem, 1vw, 0.5rem)',
                textAlign: 'center',
                padding: '0.25rem 1rem',
                fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
                fontWeight: 600,
                textTransform: 'uppercase',
              }}
              aria-label="Pairing code"
            >
              {formatDisplay(deviceCode.code.replace(/-/g, ''))}
            </div>

            {qrDataUrl && (
              <div
                style={{
                  background: '#fff',
                  padding: '0.75rem',
                  borderRadius: '0.75rem',
                  border: '2px solid rgba(255, 255, 255, 0.12)',
                }}
              >
                {/* Locally generated — no network round-trip. Sized against
                    BOTH viewport axes so it never pushes the controls off a
                    small or portrait display. */}
                <img
                  src={qrDataUrl}
                  alt={'QR code for pairing code ' + deviceCode.code}
                  width={260}
                  height={260}
                  style={{
                    display: 'block',
                    width: 'min(16.25rem, 56vw, 34vh)',
                    height: 'min(16.25rem, 56vw, 34vh)',
                  }}
                />
              </div>
            )}

            {/* Visible TTL countdown for the on-screen code. The code rotates on
                expiry (the poll loop re-requests), so tell the operator how long
                this one is good for. Ring + plain text — the text is the a11y
                source of truth; the ring is decorative. */}
            <CountdownRing seconds={secondsRemaining} />
          </>
        ) : deviceError !== null ? (
          <div
            role="alert"
            style={{ color: '#fca5a5', maxWidth: '60ch', textAlign: 'center', fontSize: '0.95rem' }}
          >
            {/* PLAIN LANGUAGE ONLY — `deviceError` is the mapped, operator-
                facing string (mode 4). The raw text sits under it behind the
                debug build flag and in the logger. */}
            <div>{deviceError}</div>
            <div className="sc-small sc-muted" style={{ marginTop: '0.25rem' }}>
              Retrying automatically.
            </div>
            <RawErrorDetail raw={deviceErrorRaw} />
          </div>
        ) : (
          <p className="sc-muted" style={{ fontSize: '1.25rem' }}>
            Generating a code…
          </p>
        )}

        {/* Deliberately demoted: typing on a TV is the last resort, kept only
            for the flows that need it (video-wall tiles pair with a
            dashboard-issued code entered here; `?code=` deep links land in the
            same view). Everything else runs off the ONE code above. */}
        <button
          type="button"
          onClick={() => setShowLegacy(true)}
          className="sc-small sc-muted"
          style={{
            background: 'none',
            border: 'none',
            textDecoration: 'underline',
            cursor: 'pointer',
            marginTop: '0.5rem',
          }}
        >
          Enter a code from your dashboard instead
        </button>

        <VersionLine />
        <FieldDiagnostics reachable={apiReachable} nowMs={nowMs} />
      </div>
    </main>
  );
}

/**
 * The dashboard hostname, emphasised inside a muted sentence. Uses the strong
 * chrome token (never a literal) so it out-reads the surrounding copy from
 * across a room.
 */
function PortalHost({ host }: { host: string }): JSX.Element {
  return (
    <span
      data-testid="pairing-portal-host"
      style={{
        color: 'var(--player-chrome-fg-strong)',
        fontWeight: 600,
        whiteSpace: 'nowrap',
      }}
    >
      {host}
    </span>
  );
}

/** Build identifier, bottom-left. Unchanged; extracted so all three views share it. */
function VersionLine(): JSX.Element {
  return (
    <div
      className="sc-small sc-muted"
      style={{
        position: 'fixed',
        bottom: '1rem',
        left: '1rem',
        fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
        // Narrow portrait panels: never collide with the diagnostics line.
        maxWidth: '32vw',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}
    >
      Player v{env.appVersion}
    </div>
  );
}

/**
 * A11 — bottom-right field diagnostics.
 *
 * A "the code won't generate" support call had literally zero data to work
 * from: the screen showed a spinner or a message and nothing about WHICH host
 * this device is talking to, whether that host is answering, or what the
 * device thinks the time is (a wrong device clock is a real cause of pairing
 * and schedule failures). All three are one glance away now, and all three are
 * readable down a phone line.
 *
 * Derived from calls the pairing flow already makes — no extra probe.
 */
function FieldDiagnostics({
  reachable,
  nowMs,
}: {
  reachable: boolean | null;
  nowMs: number;
}): JSX.Element {
  const reach =
    reachable === null ? 'checking…' : reachable ? 'reachable' : 'UNREACHABLE';
  const host = env.apiHost.length > 0 ? env.apiHost : env.apiUrl;
  return (
    <div
      className="sc-small sc-muted"
      data-testid="pairing-diagnostics"
      style={{
        position: 'fixed',
        bottom: '1rem',
        right: '1rem',
        textAlign: 'right',
        fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
        // Narrow portrait panels: clip instead of overlapping the version line
        // (the full text remains one glance away on any normal display).
        maxWidth: '62vw',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}
    >
      {host} · {reach} · {new Date(nowMs).toLocaleTimeString()}
    </div>
  );
}

/**
 * The raw failure text, for diagnostics only. Rendered ONLY in a debug build
 * (`VITE_PLAYER_DEBUG=1`, the same flag that unmutes player logging) — a
 * production screen in a shop window must never paint "Failed to fetch". In
 * every build the raw text is written to the logger, which is where a field
 * diagnosis reads it from.
 */
function RawErrorDetail({ raw }: { raw: string | null }): JSX.Element | null {
  if (!env.debugLogging || raw === null || raw.length === 0) return null;
  return (
    <div
      className="sc-small sc-muted"
      data-testid="pairing-error-raw"
      style={{
        marginTop: '0.5rem',
        fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
        wordBreak: 'break-word',
      }}
    >
      {raw}
    </div>
  );
}

// Visible countdown for the on-screen pairing code's short TTL: a thin SVG ring
// that drains as the code ages, plus the load-bearing text ("Code refreshes in
// {n}s"). The text is the accessible source of truth (aria-live so a screen
// reader hears each tick coarsely); the ring is decorative (aria-hidden).
//
// Player styling convention (see FullscreenToggle): inline styles, raw English
// strings, no i18n + no token layer. The ring assumes a nominal full window so
// the drain reads as "fresh → empty" without the component needing to know the
// configured TTL; once a fresh code is minted `seconds` jumps back up and the
// ring refills.
const COUNTDOWN_RING_RADIUS = 14;
const COUNTDOWN_RING_CIRCUMFERENCE = 2 * Math.PI * COUNTDOWN_RING_RADIUS;
// Nominal TTL the ring drains over. Purely visual — the actual re-roll is driven
// by `expiresAt`, not this value; it only sets how "full" the ring looks at the
// top of a cycle (capped at 1 so a longer real TTL still starts full).
const COUNTDOWN_RING_NOMINAL_SECONDS = 120;

function CountdownRing({ seconds }: { seconds: number }): JSX.Element {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const fraction = Math.min(1, safeSeconds / COUNTDOWN_RING_NOMINAL_SECONDS);
  // Stroke offset: 0 = full ring (fresh code), full circumference = empty.
  const dashOffset = COUNTDOWN_RING_CIRCUMFERENCE * (1 - fraction);
  const label =
    safeSeconds <= 0
      ? 'Refreshing code…'
      : 'Code refreshes in ' + safeSeconds + 's';

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.6rem',
        marginTop: '0.25rem',
        color: 'rgba(255, 255, 255, 0.55)',
        fontSize: '0.95rem',
      }}
    >
      <svg
        width="34"
        height="34"
        viewBox="0 0 34 34"
        aria-hidden="true"
        style={{ flexShrink: 0, transform: 'rotate(-90deg)' }}
      >
        <circle
          cx="17"
          cy="17"
          r={COUNTDOWN_RING_RADIUS}
          fill="none"
          stroke="rgba(255, 255, 255, 0.12)"
          strokeWidth={3}
        />
        <circle
          cx="17"
          cy="17"
          r={COUNTDOWN_RING_RADIUS}
          fill="none"
          stroke="#265fe0"
          strokeWidth={3}
          strokeLinecap="round"
          strokeDasharray={COUNTDOWN_RING_CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
          style={{ transition: 'stroke-dashoffset 1s linear' }}
        />
      </svg>
      <span aria-live="polite" data-testid="pairing-countdown">
        {label}
      </span>
    </div>
  );
}
