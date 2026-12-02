'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LivePreviewClient,
  type LivePreviewServerError,
  type LivePreviewState,
} from '@/lib/live-preview-client';
import { apiGet, ApiError } from '@/lib/api-client';
import { acquireDesignerScreensSocket } from '@/lib/screens-designer-socket';
import { useAuthStore } from '@/stores/authStore';
import type { LivePreviewBounds } from '@vewport/shared-types';

export interface UseLivePreviewResult {
  /**
   * Begin streaming the canvas to one or more screens. Accepts a
   * `ReadonlyArray<string>` for the multi-screen broadcast surface
   * (Session 7.1 Track A) and a single `string` for backward-compat
   * with Phase 7.0 callers.
   */
  start: (
    screenIds: ReadonlyArray<string> | string,
    canvas: HTMLCanvasElement,
  ) => Promise<void>;
  /**
   * Stop one specific peer (when `screenId` is given) or every active
   * peer (no arg).
   */
  stop: (screenId?: string) => Promise<void>;
  /** Aggregated session state across every active peer. */
  state: LivePreviewState;
  /**
   * Per-screen lifecycle state, indexed by `screenId`. Populated only
   * for screens currently being broadcast to. Consumers should treat
   * the absence of a key as `'idle'` for that screen.
   */
  perScreenState: ReadonlyMap<string, LivePreviewState>;
  /** Active target screen ids in insertion order. */
  targetScreenIds: ReadonlyArray<string>;
  /**
   * Session 7.1 Track B — push the designer's cursor position to the
   * connected player(s) via the `'collab'` data channel. `x` and `y`
   * are NORMALIZED canvas-space coordinates in [0, 1]. Throttled to
   * one send per animation frame; safe to call from a `mousemove`
   * handler. No-op while the underlying client hasn't been mounted
   * (unauthenticated session) or while the session is `'idle'`.
   */
  sendCursor: (x: number, y: number) => void;
  /**
   * Session 7.1 Track B — push a selection update to the player(s).
   * `bounds` are NORMALIZED canvas-space rectangles in [0, 1]. Pass
   * empty arrays to clear the player's overlay. No-op while the
   * underlying client hasn't been mounted.
   */
  sendSelection: (
    elementIds: ReadonlyArray<string>,
    bounds: ReadonlyArray<LivePreviewBounds>,
  ) => void;
  /**
   * Session 7.2 Track A — expose the shared captured `MediaStream`
   * so the designer modal can attach a `PreviewRecorder` that reads
   * the SAME stream the WebRTC peers consume (no second
   * `captureStream` call). Returns `null` while no broadcast is
   * active or while the underlying client hasn't been mounted.
   */
  getCapturedStream: () => MediaStream | null;
  /**
   * Session 7.2 Track C — most-recent server-emitted preview error.
   * Cleared either by a successful `start()` call or by
   * `clearLastError()`. Carries the `busyDesigner` field for
   * `PREVIEW_BUSY` so consumers can render "Already live by: <name>".
   */
  lastError: LivePreviewServerError | null;
  /** Reset `lastError` to `null`. */
  clearLastError: () => void;
}

const EMPTY_PER_SCREEN: ReadonlyMap<string, LivePreviewState> = new Map();
const EMPTY_TARGETS: ReadonlyArray<string> = [];

/**
 * Parses the `NEXT_PUBLIC_WEBRTC_ICE_SERVERS` env var (JSON-encoded
 * `RTCIceServer[]`) and returns the parsed value, or `undefined` when the
 * variable is unset or malformed (in which case the client falls back to its
 * built-in default Google STUN entry).
 */
function readIceServersFromEnv(): RTCIceServer[] | undefined {
  const raw = process.env['NEXT_PUBLIC_WEBRTC_ICE_SERVERS'];
  if (!raw || typeof raw !== 'string' || raw.trim().length === 0) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    const out: RTCIceServer[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const urls = record['urls'];
      if (typeof urls === 'string') {
        out.push({ urls });
      } else if (Array.isArray(urls) && urls.every((u) => typeof u === 'string')) {
        out.push({ urls: urls as string[] });
      } else {
        continue;
      }
      const username = record['username'];
      const credential = record['credential'];
      const last = out[out.length - 1];
      if (last) {
        if (typeof username === 'string') last.username = username;
        if (typeof credential === 'string') last.credential = credential;
      }
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Session 7.2 Track B — fetches the api-issued ICE config from
 * `GET /preview/ice-servers`. The api parses `WEBRTC_ICE_SERVERS` and
 * appends a freshly minted, time-limited TURN credential when the
 * operator has provisioned `TURN_AUTH_SECRET` + `TURN_URLS`. Returns
 * `undefined` on any failure so the caller can fall back to the
 * env-baked list (preserves dev experience without an api).
 *
 * The TURN credential's lifetime is bounded by `TURN_TTL_SECONDS`
 * (default 1h); a session lasting beyond that window will fail
 * ICE-restart and the user must click "Send to screen" again.
 */
interface IceConfigResponse {
  iceServers: ReadonlyArray<unknown>;
  turnExpiresAt: number | null;
}

async function fetchIceServersFromApi(): Promise<RTCIceServer[] | undefined> {
  try {
    const data = await apiGet<IceConfigResponse>('/preview/ice-servers');
    if (!data || !Array.isArray(data.iceServers)) return undefined;
    const out: RTCIceServer[] = [];
    for (const entry of data.iceServers) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const urls = record['urls'];
      if (typeof urls === 'string') {
        out.push({ urls });
      } else if (Array.isArray(urls) && urls.every((u) => typeof u === 'string')) {
        out.push({ urls: urls as string[] });
      } else {
        continue;
      }
      const last = out[out.length - 1];
      if (last) {
        const username = record['username'];
        const credential = record['credential'];
        if (typeof username === 'string') last.username = username;
        if (typeof credential === 'string') last.credential = credential;
      }
    }
    return out.length > 0 ? out : undefined;
  } catch (err: unknown) {
    // Network error, 401/403, malformed JSON — fall through to the
    // env-baked list. We don't surface these to the UI because the
    // env fallback is a perfectly functional STUN-only deployment.
    if (err instanceof ApiError && err.status === 401) {
      // Auth flow refresh handles this elsewhere; don't spam logs.
      return undefined;
    }
    return undefined;
  }
}

/**
 * React wrapper around `LivePreviewClient`. Constructs ONE client per mount,
 * pinned to the current authenticated session; tears it down on unmount.
 *
 * The hook acquires the shared `/dashboard` socket via
 * `acquireDashboardSocket()` and releases it when the component unmounts. If
 * the user is unauthenticated (no token / no active org) the hook returns a
 * no-op `start()` that rejects.
 */
export function useLivePreview(): UseLivePreviewResult {
  const accessToken = useAuthStore((s) => s.accessToken);
  const activeOrgId = useAuthStore((s) => s.activeOrgId);

  const clientRef = useRef<LivePreviewClient | null>(null);
  const releaseRef = useRef<(() => void) | null>(null);

  const [state, setState] = useState<LivePreviewState>('idle');
  const [perScreenState, setPerScreenState] = useState<
    ReadonlyMap<string, LivePreviewState>
  >(EMPTY_PER_SCREEN);
  const [targetScreenIds, setTargetScreenIds] = useState<
    ReadonlyArray<string>
  >(EMPTY_TARGETS);
  // Session 7.2 Track C — last server-emitted preview error. Drives the
  // designer modal's "Already live by …" hint when `code === 'PREVIEW_BUSY'`.
  const [lastError, setLastError] =
    useState<LivePreviewServerError | null>(null);

  const clearLastError = useCallback((): void => {
    setLastError(null);
  }, []);

  // Re-create the client whenever the session changes. The client is bound
  // to a specific socket; switching orgs requires a fresh socket and a fresh
  // client.
  //
  // Session 7.2 Track B — we now fetch the api-issued ICE config first
  // (so the TURN credential is bound to this user + has a valid TTL).
  // The fetch is awaited BEFORE constructing the LivePreviewClient so
  // every peer connection sees the same iceServers list. A cancellation
  // flag drops the result if the effect tears down mid-fetch (org
  // switch, sign-out) — we MUST NOT mount a client after teardown
  // because the cleanup callback already ran and we'd leak a socket.
  useEffect(() => {
    if (!accessToken || !activeOrgId) {
      return;
    }

    let cancelled = false;
    const acquired = acquireDesignerScreensSocket(accessToken, activeOrgId);

    let mountedClient: LivePreviewClient | null = null;
    let unsubscribe: (() => void) | null = null;
    let unsubscribeError: (() => void) | null = null;

    const initialise = async (): Promise<void> => {
      // Prefer the api-issued config (TURN time-limited creds); fall
      // back to the env-baked list if the api is unreachable, the
      // user is unauthenticated, or the response is malformed. Cached
      // for the lifetime of this hook instance — a fresh fetch fires
      // only when accessToken / activeOrgId changes (org switch or
      // sign-out + sign-in).
      const apiIce = await fetchIceServersFromApi();
      if (cancelled) return;
      const iceServers = apiIce ?? readIceServersFromEnv();

      const client = new LivePreviewClient({
        socket: acquired.socket,
        iceServers,
      });

      mountedClient = client;
      clientRef.current = client;
      releaseRef.current = acquired.release;

      unsubscribe = client.onStateChange((next) => {
        setState(next);
        setPerScreenState(client.getPerScreenState());
        setTargetScreenIds(client.getTargetScreenIds());
      });

      // Track C — surface server errors (PREVIEW_BUSY, etc.) to the
      // hook consumer. The modal reads `lastError` to render the
      // "Already live by …" hint.
      unsubscribeError = client.onError((err) => {
        setLastError(err);
      });
    };

    void initialise();

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
      if (unsubscribeError) unsubscribeError();
      // Stop any in-flight session before releasing the socket. We swallow
      // the rejection because cleanup must not throw.
      if (mountedClient) {
        void mountedClient.stop().catch(() => undefined);
      }
      acquired.release();
      clientRef.current = null;
      releaseRef.current = null;
      setState('idle');
      setPerScreenState(EMPTY_PER_SCREEN);
      setTargetScreenIds(EMPTY_TARGETS);
      setLastError(null);
    };
  }, [accessToken, activeOrgId]);

  return useMemo<UseLivePreviewResult>(
    () => ({
      state,
      perScreenState,
      targetScreenIds,
      lastError,
      clearLastError,
      start: async (
        screenIds: ReadonlyArray<string> | string,
        canvas: HTMLCanvasElement,
      ): Promise<void> => {
        const client = clientRef.current;
        if (!client) {
          throw new Error(
            'Live preview unavailable: no authenticated session',
          );
        }
        // Track C — clear any prior server error before retrying so a
        // stale "Already live by …" hint can't bleed into a fresh
        // successful broadcast.
        setLastError(null);
        await client.start(screenIds, canvas);
        setPerScreenState(client.getPerScreenState());
        setTargetScreenIds(client.getTargetScreenIds());
      },
      stop: async (screenId?: string): Promise<void> => {
        const client = clientRef.current;
        if (!client) return;
        await client.stop(screenId);
        setPerScreenState(client.getPerScreenState());
        setTargetScreenIds(client.getTargetScreenIds());
      },
      // Track B — collab forwards. Both are no-ops when the client
      // hasn't been mounted (no auth/org) and become no-ops on the
      // client side when no peers are active.
      sendCursor: (x: number, y: number): void => {
        clientRef.current?.sendCursor(x, y);
      },
      sendSelection: (
        elementIds: ReadonlyArray<string>,
        bounds: ReadonlyArray<LivePreviewBounds>,
      ): void => {
        clientRef.current?.sendSelection(elementIds, bounds);
      },
      // Track A 7.2 — expose the shared captured stream for the
      // local recorder. Returns null when no client is mounted or
      // no broadcast is active.
      getCapturedStream: (): MediaStream | null => {
        return clientRef.current?.getCapturedStream() ?? null;
      },
    }),
    [state, perScreenState, targetScreenIds, lastError, clearLastError],
  );
}
