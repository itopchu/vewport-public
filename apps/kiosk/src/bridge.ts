import { useCallback, useEffect, useRef, useState } from 'react';
import {
  KIOSK_BRIDGE_APP_SOURCE,
  KIOSK_BRIDGE_HOST_SOURCE,
  KIOSK_BRIDGE_VERSION,
  type KioskAppContext,
  type KioskBridgeHostMessage,
  type KioskEventAck,
  type ScreenInputEvent,
} from '@vewport/shared-types';

/**
 * `embedded`  — running inside the player overlay iframe; the bridge is live.
 * `standalone`— opened directly (dev/preview/tablet without a host); no bridge,
 *               so the runtime falls back to a clearly-labelled demo.
 */
export type KioskRuntimeMode = 'embedded' | 'standalone';

export interface KioskBridge {
  mode: KioskRuntimeMode;
  /** The host context once `init` arrives (embedded), else null. */
  context: KioskAppContext | null;
  /**
   * Forward a `ScreenInputEvent` to the host and (for events that produce one)
   * await the server {@link KioskEventAck}. Resolves null in standalone mode or
   * if no ack returns within the timeout.
   */
  send: (event: ScreenInputEvent) => Promise<KioskEventAck | null>;
  /** Reset the host's idle timer without a domain event (a keep-alive). */
  ping: () => void;
}

const ACK_TIMEOUT_MS = 9000;

function isHostMessage(value: unknown): value is KioskBridgeHostMessage {
  if (!value || typeof value !== 'object') return false;
  return (value as { source?: unknown }).source === KIOSK_BRIDGE_HOST_SOURCE;
}

/**
 * Connect to the player host over the versioned postMessage bridge: announce
 * `ready`, receive `init` (context), forward interaction events and match the
 * server `ack` back by `correlationId`.
 */
export function useKioskBridge(): KioskBridge {
  const mode: KioskRuntimeMode =
    typeof window !== 'undefined' && window.parent !== window
      ? 'embedded'
      : 'standalone';
  const [context, setContext] = useState<KioskAppContext | null>(null);
  const pending = useRef(new Map<string, (ack: KioskEventAck | null) => void>());
  const seq = useRef(0);

  const post = useCallback(
    (msg: Record<string, unknown>): void => {
      if (mode !== 'embedded') return;
      window.parent.postMessage(
        { source: KIOSK_BRIDGE_APP_SOURCE, v: KIOSK_BRIDGE_VERSION, ...msg },
        '*',
      );
    },
    [mode],
  );

  useEffect(() => {
    if (mode !== 'embedded') return;

    const onMessage = (e: MessageEvent): void => {
      if (!isHostMessage(e.data)) return;
      const msg = e.data;
      if (msg.type === 'init') {
        setContext(msg.context);
      } else if (msg.type === 'ack') {
        const id = msg.correlationId;
        const resolve = id ? pending.current.get(id) : undefined;
        if (id && resolve) {
          pending.current.delete(id);
          resolve(msg.ack);
        }
      }
    };

    window.addEventListener('message', onMessage);
    // Announce readiness; the host replies with `init`.
    post({ type: 'ready' });
    return () => window.removeEventListener('message', onMessage);
  }, [mode, post]);

  const send = useCallback(
    (event: ScreenInputEvent): Promise<KioskEventAck | null> => {
      if (mode !== 'embedded') return Promise.resolve(null);
      seq.current += 1;
      const correlationId = 'k' + String(seq.current);
      const withId: ScreenInputEvent = { ...event, correlationId };
      return new Promise<KioskEventAck | null>((resolve) => {
        const timer = window.setTimeout(() => {
          if (pending.current.delete(correlationId)) resolve(null);
        }, ACK_TIMEOUT_MS);
        pending.current.set(correlationId, (ack) => {
          window.clearTimeout(timer);
          resolve(ack);
        });
        post({ type: 'event', event: withId });
      });
    },
    [mode, post],
  );

  const ping = useCallback((): void => {
    post({ type: 'activity' });
  }, [post]);

  return { mode, context, send, ping };
}
