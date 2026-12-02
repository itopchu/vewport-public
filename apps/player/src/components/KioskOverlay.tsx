import { useCallback, useEffect, useRef, useState } from 'react';
import {
  KIOSK_BRIDGE_APP_SOURCE,
  KIOSK_BRIDGE_HOST_SOURCE,
  KIOSK_BRIDGE_VERSION,
  type KioskAppContext,
  type KioskBridgeAppMessage,
  type KioskBridgeHostMessage,
  type KioskEventAck,
  type PlayerKioskApp,
  type ScreenInputEnvelope,
} from '@vewport/shared-types';
import { logger } from '../utils/logger';

interface KioskOverlayProps {
  app: PlayerKioskApp;
  screenId: string;
  screenName: string;
  organizationId: string;
  emitKioskEvent: (
    envelope: ScreenInputEnvelope,
  ) => Promise<KioskEventAck | null>;
}

/** Origin of the embedded app URL, for a scoped postMessage target. */
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '*';
  }
}

/**
 * Interactive-kiosk overlay (the "screen protector" model). When a screen has a
 * Kiosk App bound, the player's normal signage keeps playing underneath as the
 * idle / attract layer; a touch swaps in the interactive app full-screen. The
 * app talks to the host over a versioned `postMessage` bridge (it posts `ready`
 * → host replies `init`; it posts `event`s → host forwards them over the socket
 * and posts the server `ack` back). After `idleTimeoutSec` of no interaction
 * the overlay reverts to attract, unmounting the app so the next customer gets
 * a fresh session.
 *
 * Purely additive: renders nothing for a non-interactive / design-only app, so
 * a screen without a kiosk app is never affected.
 */
export function KioskOverlay(props: KioskOverlayProps): JSX.Element | null {
  const { app, screenId, screenName, organizationId, emitKioskEvent } = props;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const [active, setActive] = useState(false);

  const interactive =
    app.interactive && typeof app.appUrl === 'string' && app.appUrl.length > 0;
  const url = app.appUrl ?? '';
  const origin = interactive ? originOf(url) : '*';

  const clearIdleTimer = useCallback((): void => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const goIdle = useCallback((): void => {
    clearIdleTimer();
    setActive(false);
  }, [clearIdleTimer]);

  const armIdleTimer = useCallback((): void => {
    clearIdleTimer();
    if (app.idleTimeoutSec > 0) {
      idleTimerRef.current = window.setTimeout(() => {
        logger.info('[sc-player] kiosk idle timeout — reverting to attract');
        goIdle();
      }, app.idleTimeoutSec * 1000);
    }
  }, [app.idleTimeoutSec, clearIdleTimer, goIdle]);

  // Arm / reset the idle timer on entering active; clear it on idle.
  useEffect(() => {
    if (active) {
      armIdleTimer();
    } else {
      clearIdleTimer();
    }
    return clearIdleTimer;
  }, [active, armIdleTimer, clearIdleTimer]);

  // postMessage bridge — only while the interactive app is mounted.
  useEffect(() => {
    if (!active || !interactive) return;

    const post = (msg: KioskBridgeHostMessage): void => {
      const w = iframeRef.current?.contentWindow;
      if (w) {
        w.postMessage(msg, origin);
      }
    };

    const onMessage = (e: MessageEvent): void => {
      const iframe = iframeRef.current;
      if (!iframe || e.source !== iframe.contentWindow) return;
      const data = e.data as KioskBridgeAppMessage | undefined;
      if (!data || data.source !== KIOSK_BRIDGE_APP_SOURCE) return;

      // Any inbound bridge message counts as interaction → keep the app awake.
      armIdleTimer();

      if (data.type === 'ready') {
        const context: KioskAppContext = {
          screenId,
          screenName,
          organizationId,
          capabilities: app.requiredCapabilities,
          catalogId: app.catalogId,
          templateId: app.templateId,
          theme: app.theme,
          catalog: app.catalog,
        };
        post({
          source: KIOSK_BRIDGE_HOST_SOURCE,
          v: KIOSK_BRIDGE_VERSION,
          type: 'init',
          context,
        });
        return;
      }

      if (data.type === 'event') {
        const envelope: ScreenInputEnvelope = {
          event: data.event,
          clientTs: new Date().toISOString(),
        };
        void emitKioskEvent(envelope).then((ack) => {
          if (ack) {
            post({
              source: KIOSK_BRIDGE_HOST_SOURCE,
              v: KIOSK_BRIDGE_VERSION,
              type: 'ack',
              correlationId: data.event.correlationId,
              ack,
            });
          }
        });
        // The app signalling end-of-session sends us back to attract at once.
        if (data.event.action === 'session:end') {
          goIdle();
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    active,
    interactive,
    origin,
    app.requiredCapabilities,
    app.catalogId,
    // The handshake payload also carries these three; without them a template,
    // theme or catalog change left the message handler posting stale values.
    // Re-running only re-binds a `message` listener, so the churn is cheap.
    app.templateId,
    app.theme,
    app.catalog,
    screenId,
    screenName,
    organizationId,
    emitKioskEvent,
    armIdleTimer,
    goIdle,
  ]);

  if (!interactive) return null;

  // Attract / idle layer: signage plays underneath; a touch starts the kiosk.
  if (!active) {
    return (
      <button
        type="button"
        onClick={() => setActive(true)}
        aria-label={'Touch to start ' + app.name}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 900,
          background: 'transparent',
          border: 'none',
          padding: 0,
          cursor: 'pointer',
        }}
      >
        <span
          style={{
            position: 'fixed',
            bottom: '2rem',
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '0.75rem 1.5rem',
            borderRadius: '9999px',
            background: 'rgba(0, 0, 0, 0.72)',
            color: '#ffffff',
            fontSize: '1.125rem',
            fontWeight: 600,
            letterSpacing: '0.01em',
            boxShadow: '0 0.25rem 1rem rgba(0, 0, 0, 0.4)',
            pointerEvents: 'none',
          }}
        >
          Touch to order
        </span>
      </button>
    );
  }

  // Active: the interactive app, full-screen over the signage.
  const sandbox =
    'allow-scripts allow-same-origin allow-popups' +
    (app.allowForms ? ' allow-forms' : '');
  return (
    <div
      style={{ position: 'fixed', inset: 0, zIndex: 901, background: '#000000' }}
      onPointerDown={armIdleTimer}
    >
      <iframe
        ref={iframeRef}
        src={url}
        title={app.name}
        sandbox={sandbox}
        allow="autoplay; payment; camera; microphone"
        style={{ width: '100%', height: '100%', border: 'none', display: 'block' }}
      />
    </div>
  );
}
