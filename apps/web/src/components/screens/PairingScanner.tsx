'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Camera, KeyRound, Loader2, ScanLine } from 'lucide-react';
import {
  BrowserQRCodeReader,
  type IScannerControls,
} from '@zxing/browser';
import type { PairingVerification } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { cn, formatErrorMessage } from '@/lib/utils';
import { bindDevice, confirmPairing } from '@/lib/screens-api';
import { PairingVerifyPanel } from '@/components/screens/PairingVerifyPanel';

interface PairingScannerProps {
  screenId: string;
  /** Fired after the device is successfully bound to the screen. */
  onBound: () => void;
}

/**
 * Pairing-code alphabet, in lockstep with the server's PAIRING_ALPHABET
 * (`screen-token.util.ts`) and the player's sanitizer: digits 2–9 plus A–H,
 * J, K, M, N, P–Z (excludes 0, 1, I, L, O). We extract exactly 6 such chars
 * from whatever a QR payload decodes to (the player's pairing deep link is a
 * full URL like `…/?code=A1B2CD`).
 */
// Boundary guards: a run of MORE than 6 alphabet chars is not a code — never
// silently truncate one to its first 6 (that submits a wrong code).
const CODE_PATTERN = /(?<![2-9A-HJKMNP-Z])[2-9A-HJKMNP-Z]{6}(?![2-9A-HJKMNP-Z])/;
const ALLOWED_CHAR = /[2-9A-HJKMNP-Z]/;

type TabValue = 'scan' | 'enter';

type CameraState =
  | 'idle'
  | 'requesting'
  | 'scanning'
  | 'denied'
  | 'noCamera'
  | 'insecure';

/**
 * Strip a raw decoded string to the 6-char code, or null if none present.
 *
 * URL payloads (the player QR now encodes the claim deep link
 * `<portal>/claim?code=XXXXXX`) are resolved by their `code=` param FIRST —
 * a hostname can legally contain a 6-char run of code alphabet (e.g.
 * `SCREENS.example.com`) that the bare pattern would misread as the code.
 * Non-URL payloads (the legacy bare-code QR) fall through to the pattern.
 */
export function extractCode(raw: string): string | null {
  const upper = raw.toUpperCase();
  const param = upper.match(/[?&]CODE=([2-9A-HJKMNP-Z]{6})(?![2-9A-HJKMNP-Z])/);
  if (param) return param[1] ?? null;
  const match = upper.match(CODE_PATTERN);
  return match ? match[0] : null;
}

/** Keep only allowed chars, cap at 6 (manual entry). */
function sanitizeInput(raw: string): string {
  const upper = raw.toUpperCase();
  let out = '';
  for (const ch of upper) {
    if (ch === '-') continue;
    if (ALLOWED_CHAR.test(ch) && out.length < 6) {
      out += ch;
    }
  }
  return out;
}

/** Render "XXX-XXX". */
function formatDisplay(code: string): string {
  if (code.length <= 3) return code;
  return code.slice(0, 3) + '-' + code.slice(3, 6);
}

export function PairingScanner({
  screenId,
  onBound,
}: PairingScannerProps): JSX.Element {
  const t = useTranslations('screens.pairing.scan');

  // `window.isSecureContext` decides whether getUserMedia is even available;
  // an insecure context (plain http on a non-localhost host) must default to
  // the manual-entry tab and never attempt the camera.
  const secure =
    typeof window === 'undefined' ? true : window.isSecureContext;
  const [tab, setTab] = useState<TabValue>(secure ? 'scan' : 'enter');
  const [cameraState, setCameraState] = useState<CameraState>(
    secure ? 'idle' : 'insecure',
  );
  const [binding, setBinding] = useState<boolean>(false);
  const [manualCode, setManualCode] = useState<string>('');
  // Set only when the API has mutual-confirmation ON and `pair-device` returned
  // `bound:false`: the code was consumed and a phrase issued, but no token minted
  // yet. While non-null we swap the tabbed scanner for the confirm panel.
  const [verification, setVerification] = useState<PairingVerification | null>(
    null,
  );
  // The operator has ticked "I can see this phrase on the screen" — gates the
  // "Confirm & finish" button so we never mint a token they haven't verified.
  const [phraseConfirmed, setPhraseConfirmed] = useState<boolean>(false);
  const [confirming, setConfirming] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  // Guards against double-binding when the scanner keeps decoding while a
  // bind request is already in flight.
  const handlingRef = useRef<boolean>(false);
  // Always points at the latest submit handler. The decode callback and the
  // camera-start effect read it through this ref so they don't have to list
  // `submitCode` (which changes whenever the parent passes a new `onBound`
  // closure) in their deps — otherwise the camera would needlessly restart on
  // every parent re-render.
  const submitCodeRef = useRef<(code: string) => void>(() => undefined);

  const stopCamera = useCallback((): void => {
    try {
      controlsRef.current?.stop();
    } catch {
      // already stopped — ignore
    }
    controlsRef.current = null;
    const video = videoRef.current;
    if (video && video.srcObject instanceof MediaStream) {
      for (const track of video.srcObject.getTracks()) {
        track.stop();
      }
      video.srcObject = null;
    }
  }, []);

  const submitCode = useCallback(
    async (code: string): Promise<void> => {
      if (handlingRef.current) return;
      handlingRef.current = true;
      setBinding(true);
      try {
        const result = await bindDevice(screenId, code);
        // Flag ON (mutual confirmation): the code was consumed and a phrase
        // issued, but no token minted yet. Stop the camera and move to the
        // confirm panel — we keep `handlingRef` latched so the scanner can't
        // re-fire while the operator confirms.
        if (!result.bound) {
          stopCamera();
          setVerification(result.verification);
          setBinding(false);
          return;
        }
        // Flag OFF (default): bound in one call — behave exactly as before.
        stopCamera();
        notify.success(t('toast.bound'));
        onBound();
      } catch (error: unknown) {
        const message = formatErrorMessage(error);
        // A wrong/expired code shouldn't lock the operator out of retrying —
        // re-arm the handler so the next decode (or manual submit) works.
        if (/invalid|expired/i.test(message)) {
          notify.error(t('toast.invalidCode'));
        } else {
          notify.error(t('toast.failed', { message }));
        }
        handlingRef.current = false;
        setBinding(false);
      }
    },
    [screenId, stopCamera, onBound, t],
  );
  submitCodeRef.current = (code: string): void => {
    void submitCode(code);
  };

  const startCamera = useCallback(async (): Promise<void> => {
    if (!secure) {
      setCameraState('insecure');
      return;
    }
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraState('noCamera');
      setTab('enter');
      return;
    }

    setCameraState('requesting');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
    } catch (error: unknown) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setCameraState('denied');
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        setCameraState('noCamera');
        setTab('enter');
      } else {
        setCameraState('noCamera');
        setTab('enter');
      }
      return;
    }

    const video = videoRef.current;
    if (!video) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    video.srcObject = stream;
    try {
      await video.play();
    } catch {
      // Autoplay can reject on some browsers; the stream is still live and
      // zxing reads frames regardless.
    }

    const reader = new BrowserQRCodeReader();
    try {
      const controls = await reader.decodeFromVideoElement(
        video,
        (result) => {
          if (!result || handlingRef.current) return;
          const code = extractCode(result.getText());
          if (code) {
            submitCodeRef.current(code);
          }
        },
      );
      controlsRef.current = controls;
      setCameraState('scanning');
    } catch (error: unknown) {
      // Decoder failed to attach (very old browser) — fall back to manual.
      const message = formatErrorMessage(error);
      notify.error(t('toast.failed', { message }));
      setCameraState('noCamera');
      setTab('enter');
    }
  }, [secure, t]);

  // Start the camera when the Scan tab becomes active; stop it when leaving.
  useEffect(() => {
    if (tab === 'scan' && secure) {
      void startCamera();
    } else {
      stopCamera();
      if (tab === 'scan' && !secure) {
        setCameraState('insecure');
      }
    }
    return () => {
      stopCamera();
    };
  }, [tab, secure, startCamera, stopCamera]);

  // Full teardown on unmount.
  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const handleManualChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>): void => {
      setManualCode(sanitizeInput(event.target.value));
    },
    [],
  );

  const canSubmitManual = manualCode.length === 6 && !binding;

  const handleManualSubmit = useCallback((): void => {
    if (manualCode.length !== 6 || binding) return;
    void submitCode(manualCode);
  }, [manualCode, binding, submitCode]);

  const handleManualKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Enter' && manualCode.length === 6 && !binding) {
        event.preventDefault();
        void submitCode(manualCode);
      }
    },
    [manualCode, binding, submitCode],
  );

  // PHASE 2 — finalize a deferred (mutual-confirmation) binding. Only reachable
  // once `verification` is set (i.e. the API returned `bound:false`).
  const handleConfirmBinding = useCallback(async (): Promise<void> => {
    if (!verification || !phraseConfirmed || confirming) return;
    setConfirming(true);
    try {
      await confirmPairing(screenId, verification.deviceId);
      notify.success(t('toast.bound'));
      onBound();
    } catch (error: unknown) {
      const message = formatErrorMessage(error);
      if (/expired|already|progress|paired/i.test(message)) {
        // The phrase is gone (expired / already-confirmed). Retrying would just
        // 409 again — fall back to the scanner so the operator can re-scan a
        // fresh code without closing the modal.
        notify.error(t('verification.expired'));
        setPhraseConfirmed(false);
        setVerification(null);
      } else {
        notify.error(t('toast.failed', { message }));
      }
      setConfirming(false);
    }
  }, [verification, phraseConfirmed, confirming, screenId, t, onBound]);

  // PHASE 2 panel — shown instead of the tabbed scanner while a verification
  // phrase is live. Extracted to the shared PairingVerifyPanel (also used by
  // the phone claim page); the bind/confirm requests stay here.
  if (verification) {
    return (
      <PairingVerifyPanel
        verification={verification}
        phraseConfirmed={phraseConfirmed}
        onPhraseConfirmedChange={setPhraseConfirmed}
        confirming={confirming}
        onConfirm={() => void handleConfirmBinding()}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-base font-semibold text-text-primary">{t('title')}</h3>
        <p className="mt-1 text-sm text-text-secondary">{t('description')}</p>
      </div>

      <Tabs.Root
        value={tab}
        onValueChange={(value) => setTab(value as TabValue)}
        className="flex flex-col gap-4"
      >
        <Tabs.List
          className="inline-flex gap-1 self-start rounded-md border border-border bg-bg-tertiary p-1"
          aria-label={t('title')}
        >
          <Tabs.Trigger
            value="scan"
            className={cn(
              'inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-sm font-medium text-text-secondary transition-colors',
              'hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
              'data-[state=active]:bg-bg-elevated data-[state=active]:text-text-primary',
            )}
          >
            <Camera className="h-3.5 w-3.5" aria-hidden />
            <span>{t('tabScan')}</span>
          </Tabs.Trigger>
          <Tabs.Trigger
            value="enter"
            className={cn(
              'inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-sm font-medium text-text-secondary transition-colors',
              'hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
              'data-[state=active]:bg-bg-elevated data-[state=active]:text-text-primary',
            )}
          >
            <KeyRound className="h-3.5 w-3.5" aria-hidden />
            <span>{t('tabEnter')}</span>
          </Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="scan" className="focus-visible:outline-none">
          <div className="flex flex-col items-center gap-3">
            <div className="relative aspect-square w-full max-w-[20rem] overflow-hidden rounded-xl border border-border bg-black">
              <video
                ref={videoRef}
                muted
                playsInline
                className="h-full w-full object-cover"
                aria-label={t('title')}
              />
              {/* Aim reticle */}
              <div
                className="pointer-events-none absolute inset-[15%] rounded-lg border-2 border-accent-primary/70"
                aria-hidden
              />
              {cameraState !== 'scanning' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/70 px-4 text-center">
                  {cameraState === 'requesting' ? (
                    <>
                      <Loader2
                        className="h-6 w-6 animate-spin text-text-secondary"
                        aria-hidden
                      />
                      <span className="text-sm text-text-secondary">
                        {t('permission.requesting')}
                      </span>
                    </>
                  ) : (
                    <>
                      <ScanLine
                        className="h-6 w-6 text-text-tertiary"
                        aria-hidden
                      />
                      <span className="text-sm text-text-secondary">
                        {cameraState === 'denied'
                          ? t('permission.denied')
                          : cameraState === 'insecure'
                            ? t('permission.insecureContext')
                            : t('permission.noCamera')}
                      </span>
                      {(cameraState === 'denied' ||
                        cameraState === 'noCamera') && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => setTab('enter')}
                        >
                          {t('tabEnter')}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )}
              {binding && cameraState === 'scanning' && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/60">
                  <Loader2
                    className="h-7 w-7 animate-spin text-text-primary"
                    aria-hidden
                  />
                </div>
              )}
            </div>
            <p className="max-w-[40ch] text-center text-xs text-text-tertiary">
              {t('description')}
            </p>
          </div>
        </Tabs.Content>

        <Tabs.Content value="enter" className="focus-visible:outline-none">
          <div className="flex flex-col items-center gap-4 py-2">
            <label
              htmlFor="pairing-manual-code"
              className="self-start text-sm font-medium text-text-secondary"
            >
              {t('enterLabel')}
            </label>
            <input
              id="pairing-manual-code"
              type="text"
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              value={formatDisplay(manualCode)}
              onChange={handleManualChange}
              onKeyDown={handleManualKeyDown}
              placeholder={t('enterPlaceholder')}
              aria-label={t('enterLabel')}
              disabled={binding}
              className={cn(
                'w-full max-w-[18rem] rounded-md border border-border bg-bg-tertiary px-4 py-3 text-center',
                'font-mono text-2xl font-semibold uppercase tracking-[0.3em] text-text-primary outline-none transition-colors',
                'focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted',
              )}
            />
            <Button
              type="button"
              onClick={handleManualSubmit}
              disabled={!canSubmitManual}
              className="gap-1.5"
            >
              {binding && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
              <span>{t('submit')}</span>
            </Button>
          </div>
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
