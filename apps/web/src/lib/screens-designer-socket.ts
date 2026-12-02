'use client';

import { io, type Socket } from 'socket.io-client';
import { env } from '@/lib/env';

/**
 * Refcounted singleton that opens a `/screens` namespace socket on the api
 * authenticated as a DESIGNER (not a player). Mirrors `dashboard-socket.ts`
 * but lands on the live-preview signaling gateway:
 *
 *   - the screens gateway dual-auths on `auth.role === 'designer'`, falling
 *     back to player screen-token handshake otherwise (see
 *     `apps/api/src/modules/screens/gateways/screens.gateway.ts`);
 *   - this socket carries ONLY the WebRTC signaling envelope
 *     (`preview:offer / preview:answer / preview:ice / preview:end` plus the
 *     `*-from-server` echoes); it intentionally does not subscribe to the
 *     player-status feed (which lives on `/dashboard`).
 *
 * Use `acquireDesignerScreensSocket(token, orgId)` to get a connected socket
 * + a `release()` callback. Lifecycle matches the dashboard socket: when the
 * last consumer releases, the socket disconnects.
 */

const LOG_PREFIX = '[screens-designer-ws]';

interface PoolEntry {
  socket: Socket;
  refCount: number;
  key: string;
}

let entry: PoolEntry | null = null;

function resolveScreensUrl(): string {
  return env.apiBaseUrl.replace(/\/v1$/, '') + '/screens';
}

function makeKey(accessToken: string, orgId: string): string {
  return accessToken + ':' + orgId;
}

function createSocket(accessToken: string, orgId: string): Socket {
  const url = resolveScreensUrl();
  const socket = io(url, {
    auth: { token: accessToken, orgId, role: 'designer' },
    transports: ['websocket'],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 30000,
    randomizationFactor: 0.5,
  });
  socket.on('connect', () => {
    if (typeof console !== 'undefined') {
      console.debug(LOG_PREFIX + ' connected', { url, orgId });
    }
  });
  socket.on('connect_error', (error: Error) => {
    if (typeof console !== 'undefined') {
      console.debug(LOG_PREFIX + ' connect_error', { message: error.message });
    }
  });
  return socket;
}

export interface AcquiredDesignerSocket {
  socket: Socket;
  release: () => void;
}

export function acquireDesignerScreensSocket(
  accessToken: string,
  orgId: string,
): AcquiredDesignerSocket {
  const key = makeKey(accessToken, orgId);
  if (entry && entry.key !== key) {
    entry.socket.removeAllListeners();
    entry.socket.disconnect();
    entry = null;
  }
  if (!entry) {
    entry = {
      socket: createSocket(accessToken, orgId),
      refCount: 0,
      key,
    };
  }
  entry.refCount += 1;
  const owned = entry;

  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    if (entry !== owned) return;
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
      entry.socket.removeAllListeners();
      entry.socket.disconnect();
      entry = null;
    }
  };

  return { socket: owned.socket, release };
}

export function __resetDesignerScreensSocketForTests(): void {
  if (entry) {
    entry.socket.removeAllListeners();
    entry.socket.disconnect();
    entry = null;
  }
}
