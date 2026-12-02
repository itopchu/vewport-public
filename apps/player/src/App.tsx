import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PairingScreen } from './components/PairingScreen';
import { PlayerView } from './components/PlayerView';
import { env } from './utils/env';
import { STORAGE_KEYS } from './utils/constants';
import {
  resolveEnrollToken,
  resolveInitialToken,
  stripEnrollParam,
} from './utils/boot';
import { enroll } from './utils/api';
import {
  clearAllPlayerState,
  getStoredToken,
  setStoredConfig,
  setStoredScreen,
  setStoredToken,
} from './utils/storage';

/**
 * Player boot state machine.
 *
 *  - `enrolling` — a no-code provisioning deep link (`?enroll=<token>`, P3.3) was
 *    present on a FRESH device. We show a brief "Enrolling…" splash while the
 *    async self-enroll resolves, instead of flashing the PairingScreen. On
 *    success → `paired`; on failure (410 / network) → `unpaired` (the normal
 *    PairingScreen), with NO retry loop (the param is consumed and stripped).
 *  - `paired` — a screen token is present; render the PlayerView.
 *  - `unpaired` — no token, no usable enroll link; render the PairingScreen.
 */
type BootPhase = 'enrolling' | 'paired' | 'unpaired';

export function App(): JSX.Element {
  // Synchronous, engine-free boot decisions (safe in the initializer):
  //  1. a valid stored token wins outright (slug-checked in resolveInitialToken);
  //  2. else, a `?enroll=` deep link on a fresh device starts the enroll splash;
  //  3. else, the normal pairing screen.
  // resolveEnrollToken() returns null once a token is stored, so a reload AFTER a
  // successful enroll lands in `paired` here, never `enrolling` — no re-enroll.
  const [token, setToken] = useState<string | null>(() => resolveInitialToken());
  const [phase, setPhase] = useState<BootPhase>(() => {
    if (resolveInitialToken() !== null) return 'paired';
    return resolveEnrollToken() !== null ? 'enrolling' : 'unpaired';
  });

  // Latch so the enroll runs exactly once even under StrictMode's double-invoke
  // (the enrollment token is single-use — a second POST would 410).
  const enrollStartedRef = useRef<boolean>(false);

  const handlePaired = useCallback((): void => {
    setToken(getStoredToken());
    setPhase('paired');
  }, []);

  const handleUnpair = useCallback((): void => {
    clearAllPlayerState();
    setToken(null);
    setPhase('unpaired');
  }, []);

  // No-code self-enroll (P3.3). Runs once when we boot into the `enrolling`
  // phase: POST the deep-link token, persist the returned bundle on the SAME
  // storage path as a normal claim, strip the `?enroll=` param so a reload can't
  // replay it, then boot straight to playback. Any failure (410/expired/network)
  // falls back to the PairingScreen — never loops.
  useEffect(() => {
    if (phase !== 'enrolling') return;
    if (enrollStartedRef.current) return;
    enrollStartedRef.current = true;

    const enrollToken = resolveEnrollToken();
    if (!enrollToken) {
      // Defensive: nothing to enroll (e.g. a token appeared between the
      // initializer and this effect) — drop to the pairing screen.
      setPhase('unpaired');
      return;
    }

    void (async (): Promise<void> => {
      try {
        const bundle = await enroll(enrollToken);
        // The enrollment token is SINGLE-USE — once the POST succeeds we MUST
        // commit the result even if React remounted us mid-flight (StrictMode's
        // dev double-invoke, or any real remount): dropping it would brick the
        // "Enrolling…" splash AND burn the token (a retry would 410). Storage
        // writes are safe regardless of mount state, and the setState lands on
        // the live (re)mounted root. The single POST is already guaranteed by
        // enrollStartedRef, so there is nothing to cancel here.
        setStoredToken(bundle.token);
        setStoredScreen(bundle.screen);
        setStoredConfig(bundle.config);
        // Strip the consumed token from the address bar so a reload can't replay
        // it; the now-stored token also keeps resolveEnrollToken() null next boot.
        stripEnrollParam();
        setToken(bundle.token);
        setPhase('paired');
      } catch {
        // 410 (invalid/expired/used) or a network error → fall back to the
        // normal pairing screen. Strip the dead param so a reload doesn't
        // re-attempt a spent token.
        stripEnrollParam();
        setPhase('unpaired');
      }
    })();
  }, [phase]);

  // Keep multiple tabs / windows in sync via the storage event.
  useEffect(() => {
    function handleStorage(event: StorageEvent): void {
      if (event.key !== STORAGE_KEYS.token && event.key !== null) return;
      const next = getStoredToken();
      setToken(next);
      // Don't yank an in-flight enroll splash out from under itself; let the
      // enroll effect own the transition. Otherwise reflect the stored token.
      setPhase((prev) => {
        if (prev === 'enrolling') return prev;
        return next !== null ? 'paired' : 'unpaired';
      });
    }
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  return (
    <ErrorBoundary>
      {phase === 'enrolling' ? (
        <EnrollingSplash />
      ) : token === null ? (
        <PairingScreen onPaired={handlePaired} />
      ) : (
        <PlayerView token={token} onUnpair={handleUnpair} />
      )}
    </ErrorBoundary>
  );
}

/**
 * Brief splash shown while a `?enroll=` deep link self-provisions the screen, so
 * the operator sees "Enrolling…" rather than a flash of the pairing screen.
 * Player styling convention: inline styles + raw English (no i18n / token layer).
 */
function EnrollingSplash(): JSX.Element {
  return (
    <main className="sc-screen">
      <div className="sc-center">
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '0.75rem',
          }}
        >
          <h1 style={{ margin: 0, fontSize: '2rem', fontWeight: 600 }}>
            Enrolling this screen…
          </h1>
          <p
            className="sc-muted"
            aria-live="polite"
            style={{ margin: 0, maxWidth: '52ch', fontSize: '1.1rem' }}
          >
            Setting up this display from your provisioning link.
          </p>
        </div>

        <div
          className="sc-small sc-muted"
          style={{
            position: 'fixed',
            bottom: '1rem',
            left: '1rem',
            fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
          }}
        >
          Player v{env.appVersion}
        </div>
      </div>
    </main>
  );
}
