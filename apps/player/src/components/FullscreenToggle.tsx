import { useCallback, useEffect, useRef, useState } from 'react';
import { unlockEmergencyAudio } from '../utils/audio-unlock';

/**
 * Whole-screen toggle for the player. A signage display is usually launched in
 * kiosk fullscreen, but on a desktop browser (or a TV stick browser opened
 * to the kiosk URL) the operator needs a way to fill the screen and to leave
 * it again. This control:
 *
 *  - covers the WHOLE screen via the standard Fullscreen API
 *    (`documentElement.requestFullscreen`), with a webkit fallback;
 *  - is revertable from a REMOTE / KEYBOARD: `F` toggles, and `Esc` (which most
 *    TV remotes map to Back) exits — both handled without the on-screen button;
 *  - offers an on-screen button for touch / mouse / remote-OK, which auto-hides
 *    after a few seconds of inactivity so it never burns into a 24/7 screen.
 *
 * ONE-SHOT BUTTON: the button's only purpose is to drop the browser chrome /
 * extra content the kiosk shows when it is NOT fullscreen. Once fullscreen has
 * been entered that job is done, so the on-screen button RETIRES for good (it
 * does not reappear, even after exiting). `F` / `Esc` keep toggling fullscreen
 * for an operator who needs it again — they just never see the button again.
 *
 * FORCE FULLSCREEN (AUTO): when the per-screen operator setting
 * `forceFullscreen` is on, the component auto-enters fullscreen on the next
 * qualifying user gesture (any pointerdown; any keydown EXCEPT Escape, so an
 * Esc exit never ricochets straight back in on its own keydown) and re-enters
 * on the next gesture whenever fullscreen is lost. There is no timer-based
 * re-entry — `requestFullscreen` outside a transient user activation always
 * rejects, so "automatic" IS "on the next gesture"; a device that never
 * receives input keeps using OS/browser kiosk mode instead. While forced,
 * `F` becomes enter-only (an F exit would be undone by its own keydown) and
 * the on-screen button is redundant (any tap enters), so it is suppressed.
 * Turning the setting OFF never programmatically exits — the screen simply
 * stops re-entering.
 *
 * Self-contained and engine-agnostic — it only talks to the Fullscreen API.
 */

/** Document with the (older) webkit-prefixed fullscreen members. */
interface FsDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}
/** Element with the (older) webkit-prefixed request member. */
interface FsElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

const HIDE_DELAY_MS = 3000;

function currentFullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null;
  const d = document as FsDocument;
  return document.fullscreenElement ?? d.webkitFullscreenElement ?? null;
}

function isFullscreenSupported(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.documentElement as FsElement;
  return (
    typeof el.requestFullscreen === 'function' ||
    typeof el.webkitRequestFullscreen === 'function'
  );
}

async function enterFullscreen(): Promise<void> {
  const el = document.documentElement as FsElement;
  if (typeof el.requestFullscreen === 'function') {
    await el.requestFullscreen();
    return;
  }
  if (typeof el.webkitRequestFullscreen === 'function') {
    await el.webkitRequestFullscreen();
  }
}

async function exitFullscreen(): Promise<void> {
  const d = document as FsDocument;
  if (typeof document.exitFullscreen === 'function') {
    await document.exitFullscreen();
    return;
  }
  if (typeof d.webkitExitFullscreen === 'function') {
    await d.webkitExitFullscreen();
  }
}

export function FullscreenToggle({
  forceFullscreen = false,
}: {
  /** Per-screen operator setting "Force fullscreen (auto)". Absent ⇒ false. */
  forceFullscreen?: boolean;
}): JSX.Element | null {
  const [supported] = useState<boolean>(isFullscreenSupported);
  const [isFs, setIsFs] = useState<boolean>(() => currentFullscreenElement() !== null);
  const [visible, setVisible] = useState<boolean>(true);
  // Once fullscreen has been entered the button has served its purpose and is
  // retired permanently. Initialise from the current state so a kiosk launched
  // already-fullscreen never shows the button at all.
  const [used, setUsed] = useState<boolean>(() => currentFullscreenElement() !== null);
  const hideTimer = useRef<number | null>(null);
  // Ref mirror of the force prop so the window-level listener sets below never
  // re-bind on a live prop flip (dashboard toggle → config:updated → rerender).
  const forceRef = useRef<boolean>(forceFullscreen);
  useEffect(() => {
    forceRef.current = forceFullscreen;
  }, [forceFullscreen]);

  const scheduleHide = useCallback((): void => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setVisible(false), HIDE_DELAY_MS);
  }, []);

  const reveal = useCallback((): void => {
    setVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  const toggle = useCallback((): void => {
    // Emergency-audio prime: this runs inside a real user gesture (button click
    // or `F` keydown), so it is the right moment to one-time-unlock the audio
    // pipeline. A later emergency MEDIA takeover (`withSound`) can then play its
    // `<video>` unmuted; if priming was blocked, the renderer's muted fallback
    // still applies. Safe + idempotent + never throws.
    unlockEmergencyAudio();
    // requestFullscreen must run inside a user gesture — every caller here
    // (button click, `F` keydown) qualifies. A rejected request (no gesture,
    // policy block) is swallowed; the state listener keeps the icon honest.
    if (currentFullscreenElement() !== null) {
      void exitFullscreen().catch(() => undefined);
    } else {
      void enterFullscreen().catch(() => undefined);
    }
  }, []);

  // Track fullscreen state from ALL exit paths — the button, `F`, the native
  // `Esc`, and a remote Back — so the icon + visibility always match reality.
  useEffect(() => {
    const onChange = (): void => {
      const fs = currentFullscreenElement() !== null;
      setIsFs(fs);
      // Entering fullscreen fulfils the button's purpose → retire it for good.
      // On exit, just re-reveal (the render gate keeps it hidden once `used`).
      if (fs) {
        setUsed(true);
      } else {
        reveal();
      }
    };
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange as EventListener);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener(
        'webkitfullscreenchange',
        onChange as EventListener,
      );
    };
  }, [reveal]);

  // Keyboard / remote: `F` toggles fullscreen (Esc exits natively). Ignored
  // when chorded so it never clashes with the Ctrl+Shift+U unpair shortcut.
  // Under forceFullscreen, `F` is ENTER-ONLY: an F exit would be instantly
  // undone by its own keydown sibling gesture listener, so a deliberate
  // swallow is the honest behavior (Esc still exits natively; the next
  // gesture re-enters — releasing the screen is the dashboard toggle's job).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (
        (e.key === 'f' || e.key === 'F') &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        if (forceRef.current && currentFullscreenElement() !== null) {
          return;
        }
        toggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  // Reveal on any activity, then auto-hide so the control never burns in.
  // `pointerdown` / `keydown` are real user gestures, so also use them to
  // one-time-prime the emergency-audio pipeline — this covers a kiosk launched
  // already-fullscreen (where the button never appears and `toggle` is never
  // called) but that still receives the occasional tap / key. `pointermove`
  // is NOT a qualifying gesture for audio, so it only reveals the control.
  //
  // FORCE FULLSCREEN rides the SAME gesture listeners (they run above the
  // render gate, so they keep working after the button retires and while it
  // is suppressed): when the setting is on and the document is not fullscreen,
  // a qualifying gesture attempts entry. Escape keydown is excluded —
  // browsers deliver it while exiting fullscreen, and re-entering on it would
  // ricochet the exit straight back in. Never preventDefault here: the
  // gesture must keep reaching whatever the user actually touched.
  useEffect(() => {
    const forceEnter = (): void => {
      if (
        forceRef.current &&
        supported &&
        currentFullscreenElement() === null
      ) {
        void enterFullscreen().catch(() => undefined);
      }
    };
    const onActivity = (): void => reveal();
    const onPointerGesture = (): void => {
      unlockEmergencyAudio();
      reveal();
      forceEnter();
    };
    const onKeyGesture = (e: KeyboardEvent): void => {
      unlockEmergencyAudio();
      reveal();
      if (e.key !== 'Escape') forceEnter();
    };
    window.addEventListener('pointermove', onActivity);
    window.addEventListener('pointerdown', onPointerGesture);
    window.addEventListener('keydown', onKeyGesture);
    scheduleHide();
    return () => {
      window.removeEventListener('pointermove', onActivity);
      window.removeEventListener('pointerdown', onPointerGesture);
      window.removeEventListener('keydown', onKeyGesture);
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, [reveal, scheduleHide, supported]);

  // Not available, already used (fullscreen has been entered at least once),
  // or forced — any gesture anywhere enters, so the one-shot button is
  // redundant while the setting is on.
  if (!supported || used || forceFullscreen) return null;

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={
        isFs ? 'Exit fullscreen (Esc or F)' : 'Enter fullscreen (F)'
      }
      title={isFs ? 'Exit fullscreen — Esc or F' : 'Fullscreen — F'}
      data-testid="player-fullscreen-toggle"
      data-fullscreen={isFs ? 'true' : 'false'}
      style={{
        position: 'fixed',
        bottom: '0.75rem',
        right: '0.75rem',
        display: 'flex',
        width: '2.5rem',
        height: '2.5rem',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: '0.5rem',
        border: '1px solid rgba(255, 255, 255, 0.18)',
        background: 'rgba(0, 0, 0, 0.55)',
        color: '#ffffff',
        cursor: 'pointer',
        opacity: visible ? 1 : 0,
        transition: 'opacity 300ms ease',
        pointerEvents: visible ? 'auto' : 'none',
        zIndex: 999,
      }}
    >
      {isFs ? <ExitFullscreenIcon /> : <EnterFullscreenIcon /> }
    </button>
  );
}

function EnterFullscreenIcon(): JSX.Element {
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
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
      <path d="M3 16v3a2 2 0 0 0 2 2h3" />
      <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

function ExitFullscreenIcon(): JSX.Element {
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
      <path d="M8 3v3a2 2 0 0 1-2 2H3" />
      <path d="M21 8h-3a2 2 0 0 1-2-2V3" />
      <path d="M3 16h3a2 2 0 0 1 2 2v3" />
      <path d="M16 21v-3a2 2 0 0 1 2-2h3" />
    </svg>
  );
}
