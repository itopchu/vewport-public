import { logger } from './logger';

/**
 * Emergency-audio unlock (one-time, gesture-primed).
 *
 * Browsers block UNMUTED `<video>.play()` (and starting an `AudioContext`)
 * until the page has seen a real user gesture. A signage display normally
 * never receives one — it just renders. So a later EMERGENCY media takeover
 * that requests sound (`AlertContentKind.MEDIA` + `withSound`) would be forced
 * to fall back to muted playback.
 *
 * This helper "primes" the audio pipeline from the player's existing user
 * gestures (fullscreen toggle / tap / key) so a subsequent emergency `<video>`
 * can play UNMUTED. It is:
 *
 *   - ONE-TIME — after the first successful prime it is a cheap no-op.
 *   - SAFE — every browser call is wrapped in try/catch; it NEVER throws and
 *     never rejects, so a gesture handler can call it freely.
 *   - BEST-EFFORT — if the browser still refuses (private-mode policy, no
 *     `AudioContext`, a stricter autoplay policy), the renderer's muted
 *     fallback (`renderLivestreamToDOM({ withSound })`) still applies. Priming
 *     IMPROVES the odds of unmuted emergency audio; it does not guarantee it.
 *
 * Two complementary tricks, both inside the gesture:
 *   1. Create/resume a shared `AudioContext` and play a tiny silent buffer —
 *      this "unlocks" the Web Audio graph for the page's lifetime.
 *   2. Briefly muted→unmuted `play()`/`pause()` a throwaway `<video>` so the
 *      media-element autoplay gate also records the gesture.
 *
 * Both are deliberately small and silent so they are inaudible and cheap.
 */

/** Window with the (older) webkit-prefixed AudioContext constructor. */
interface WebkitWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

let unlocked = false;
/** Kept alive for the page's lifetime so the unlocked graph isn't GC'd. */
let sharedAudioContext: AudioContext | null = null;

/** Has emergency audio already been primed in this session? */
export function isAudioUnlocked(): boolean {
  return unlocked;
}

/**
 * Prime the audio pipeline from a user gesture so a later emergency video can
 * play unmuted. Idempotent and exception-proof — safe to call from any gesture
 * handler (e.g. the fullscreen toggle, a tap, a key press). No-op after the
 * first successful prime.
 */
export function unlockEmergencyAudio(): void {
  if (unlocked) return;
  if (typeof window === 'undefined') return;

  // 1. Web Audio unlock — create/resume a shared AudioContext and play a
  //    1-sample silent buffer. This records the gesture for the page's
  //    AudioContext lifetime.
  try {
    const Ctor =
      window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
    if (Ctor) {
      if (!sharedAudioContext) {
        sharedAudioContext = new Ctor();
      }
      // resume() returns a promise in modern browsers; swallow rejection.
      const resumed = sharedAudioContext.resume();
      if (resumed && typeof resumed.catch === 'function') {
        resumed.catch(() => undefined);
      }
      const buffer = sharedAudioContext.createBuffer(
        1,
        1,
        sharedAudioContext.sampleRate,
      );
      const sourceNode = sharedAudioContext.createBufferSource();
      sourceNode.buffer = buffer;
      sourceNode.connect(sharedAudioContext.destination);
      sourceNode.start(0);
    }
  } catch {
    // No AudioContext / blocked — the media-element trick below may still work,
    // and the renderer's muted fallback covers a total failure.
  }

  // 2. Media-element unlock — muted→unmuted play()/pause() a throwaway <video>.
  //    Some engines gate <video> autoplay separately from Web Audio, so prime
  //    both. Muted play is always allowed; flipping unmuted inside the gesture
  //    teaches the media gate the page is gesture-activated.
  try {
    const probe = document.createElement('video');
    probe.muted = true;
    probe.defaultMuted = true;
    probe.setAttribute('playsinline', '');
    probe.volume = 0;
    const attempt = probe.play();
    if (attempt && typeof attempt.then === 'function') {
      attempt
        .then(() => {
          try {
            probe.pause();
          } catch {
            // ignore
          }
        })
        .catch(() => undefined);
    }
  } catch {
    // ignore — best-effort.
  }

  unlocked = true;
  logger.debug('[sc-player] emergency audio primed from user gesture');
}
