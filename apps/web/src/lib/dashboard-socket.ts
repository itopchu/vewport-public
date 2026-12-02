'use client';

import { io, type Socket } from 'socket.io-client';
import { env } from '@/lib/env';

/**
 * Dashboard Socket.IO manager — module-level singleton that owns ONE
 * connection to the `/dashboard` namespace per (token, orgId) pair. Replaces
 * the per-hook socket created previously by `useScreensSocket`, so feature
 * code (status events, live preview signaling, future broadcasts) can share
 * a single multiplexed connection without double-authenticating.
 *
 * The singleton is keyed on `accessToken + orgId` so a session refresh or
 * org switch tears down the prior socket and connects a fresh one. Callers
 * use `acquireDashboardSocket()` to get a connected socket and a release
 * callback; the underlying socket disconnects only when its refcount drops
 * to zero.
 */

const LOG_PREFIX = '[dashboard-ws]';

interface PoolEntry {
  socket: Socket;
  refCount: number;
  key: string;
}

let entry: PoolEntry | null = null;

function resolveDashboardUrl(): string {
  // `env.apiBaseUrl` includes the `/v1` prefix (e.g. http://localhost:4000/v1).
  // Socket.IO namespaces live on the API origin, not under /v1.
  return env.apiBaseUrl.replace(/\/v1$/, '') + '/dashboard';
}

function makeKey(accessToken: string, orgId: string): string {
  return accessToken + ':' + orgId;
}

function createSocket(accessToken: string, orgId: string): Socket {
  const url = resolveDashboardUrl();
  const socket = io(url, {
    auth: { token: accessToken, orgId },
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

export interface AcquiredSocket {
  socket: Socket;
  release: () => void;
}

/**
 * Acquire (and connect, if needed) the dashboard socket for the given session.
 * Returns the live `Socket` plus a `release()` function the caller MUST invoke
 * when finished. When the last consumer releases, the socket disconnects.
 *
 * Switching `(accessToken, orgId)` while another consumer is still holding
 * the old socket transparently disposes the old socket and starts a new one;
 * the new caller gets the new socket, the prior holder's release still fires
 * (no-op against the closed socket).
 */
export function acquireDashboardSocket(
  accessToken: string,
  orgId: string,
): AcquiredSocket {
  const key = makeKey(accessToken, orgId);
  if (entry && entry.key !== key) {
    // Session changed — tear down the old socket regardless of refcount.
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
    if (entry !== owned) {
      // Session already swapped under us; nothing to release on the new entry.
      return;
    }
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
      entry.socket.removeAllListeners();
      entry.socket.disconnect();
      entry = null;
    }
  };

  return { socket: owned.socket, release };
}

/**
 * Returns the currently acquired dashboard socket WITHOUT incrementing the
 * refcount, or null if none is connected. Used by features that already
 * piggyback on an outer hook's lifecycle (e.g. live preview, which is mounted
 * inside `(dashboard)/layout.tsx` where `useScreensSocket()` already runs).
 */
export function peekDashboardSocket(): Socket | null {
  return entry?.socket ?? null;
}

/**
 * Test-only: forcibly reset the singleton. Production code never calls this.
 */
export function __resetDashboardSocketForTests(): void {
  if (entry) {
    entry.socket.removeAllListeners();
    entry.socket.disconnect();
    entry = null;
  }
}
