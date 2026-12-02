import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { EnvConfig } from '../../../config/app.config';

/**
 * In-memory live-preview session tracker (Phase 7 / Track C, Session 7.1
 * Track A: multi-screen broadcast).
 *
 * The api never relays media — it only owns the WebRTC signaling state.
 * One designer may broadcast to N screens simultaneously, but each screen
 * may only host ONE active session at a time. The `byScreen` index keeps
 * `getByScreen` O(1) and the `byDesigner` index — now `Map<userId,
 * Set<sessionId>>` — keeps `getByDesigner` O(k) where k is the number of
 * screens the designer is currently broadcasting to.
 *
 * Ownership rules:
 *  - `start()` is the only ingress; it throws `SessionAlreadyActiveError`
 *    when the SCREEN is already held (by anyone, including the same
 *    designer) so the gateway can translate to `PREVIEW_BUSY`.
 *  - `end()`/`endByDesigner()` are idempotent egresses — duplicate calls
 *    on disconnect are expected and silently ignored. `endByDesigner()`
 *    now ends ALL sessions for a designer (multi-screen disconnect).
 *  - `evictExpired()` runs every 60s via the lifecycle interval and
 *    auto-ends any session older than `WEBRTC_PREVIEW_MAX_DURATION_SEC`.
 *
 * State invariants:
 *  - The 3 maps stay in sync at all times. Every mutation that touches
 *    more than one map flows through `removeFromIndexes()`.
 *  - Listeners registered via `onSessionEnded` see every termination
 *    (designer-end, player-end, designer-disconnect, expired) but never
 *    the start — the gateway logs starts itself for symmetry with the
 *    rest of the WebSocket events.
 */

export interface PreviewSession {
  sessionId: string;
  designerUserId: string;
  screenId: string;
  startedAt: Date;
}

export type SessionEndReason =
  | 'designer-end'
  | 'player-end'
  | 'designer-disconnect'
  | 'expired';

export interface SessionEndEvent {
  sessionId: string;
  designerUserId: string;
  screenId: string;
  reason: SessionEndReason;
}

/**
 * Thrown by `start()` when the designer or the screen already has an
 * active session. The gateway catches this specifically and emits a
 * `'preview:error'` with code `PREVIEW_BUSY`.
 */
export class SessionAlreadyActiveError extends Error {
  constructor(
    public readonly designerUserId: string,
    public readonly existingScreenId: string,
  ) {
    super(
      'Preview session already active for designer ' +
        designerUserId +
        ' on screen ' +
        existingScreenId,
    );
    this.name = 'SessionAlreadyActiveError';
  }
}

@Injectable()
export class PreviewSessionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PreviewSessionService.name);
  private readonly sessions = new Map<string, PreviewSession>();
  private readonly byDesigner = new Map<string, Set<string>>();
  private readonly byScreen = new Map<string, string>();
  private readonly listeners: Array<(e: SessionEndEvent) => void> = [];
  private readonly maxDurationMs: number;
  private readonly evictionIntervalMs = 60_000;
  private readonly schedulersEnabled: boolean;
  private cleanupHandle: NodeJS.Timeout | null = null;

  constructor(config: ConfigService<EnvConfig, true>) {
    const sec = config.get('WEBRTC_PREVIEW_MAX_DURATION_SEC', { infer: true });
    this.maxDurationMs = sec * 1000;
    this.schedulersEnabled = config.get('BACKGROUND_SCHEDULERS_ENABLED', {
      infer: true,
    });
  }

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21): a scheduler-disabled
    // process (the recorder) never hosts preview sessions, so its in-memory
    // map stays empty and the sweep would only burn an idle timer.
    if (!this.schedulersEnabled) {
      this.logger.log(
        'Preview session sweeper not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    this.cleanupHandle = setInterval(
      () => this.evictExpired(),
      this.evictionIntervalMs,
    );
    // Don't keep the Node event loop alive just for this sweep.
    this.cleanupHandle.unref?.();
    this.logger.log(
      'Preview session sweeper armed (interval=' +
        String(this.evictionIntervalMs) +
        'ms, maxDuration=' +
        String(this.maxDurationMs) +
        'ms)',
    );
  }

  onModuleDestroy(): void {
    if (this.cleanupHandle) {
      clearInterval(this.cleanupHandle);
      this.cleanupHandle = null;
    }
  }

  /**
   * Allocate a session for `designerUserId` previewing on `screenId`.
   *
   * As of Session 7.1 (multi-screen broadcast) a designer may hold MANY
   * sessions concurrently — one per screen. The only conflict is on the
   * SCREEN: a screen can host exactly one active session, regardless of
   * which designer holds it (so a same-designer-same-screen retry still
   * throws — the caller must `end()` the existing session first for
   * idempotency).
   *
   * @throws {SessionAlreadyActiveError} if the screen is already held by
   *   any session (same or different designer).
   */
  start(
    designerUserId: string,
    screenId: string,
  ): { sessionId: string } {
    const existingByScreen = this.byScreen.get(screenId);
    if (existingByScreen !== undefined) {
      const existing = this.sessions.get(existingByScreen);
      const heldBy = existing?.designerUserId ?? '<unknown>';
      this.logger.warn(
        'preview session start rejected: screen ' +
          screenId +
          ' already held by designer ' +
          heldBy,
      );
      throw new SessionAlreadyActiveError(heldBy, screenId);
    }

    const sessionId = randomUUID();
    const session: PreviewSession = {
      sessionId,
      designerUserId,
      screenId,
      startedAt: new Date(),
    };
    this.sessions.set(sessionId, session);
    let designerSet = this.byDesigner.get(designerUserId);
    if (!designerSet) {
      designerSet = new Set<string>();
      this.byDesigner.set(designerUserId, designerSet);
    }
    designerSet.add(sessionId);
    this.byScreen.set(screenId, sessionId);
    this.logger.log(
      'preview session started: ' +
        sessionId +
        ' (designer=' +
        designerUserId +
        ', screen=' +
        screenId +
        ', designerActive=' +
        String(designerSet.size) +
        ')',
    );
    return { sessionId };
  }

  /**
   * Idempotent terminate. Missing sessions are a no-op (expected on
   * duplicate disconnect events).
   */
  end(sessionId: string, reason: SessionEndReason = 'designer-end'): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    this.removeFromIndexes(session);
    this.logger.log(
      'preview session ended: ' +
        sessionId +
        ' (reason=' +
        reason +
        ', designer=' +
        session.designerUserId +
        ', screen=' +
        session.screenId +
        ')',
    );
    this.notifyEnded({
      sessionId: session.sessionId,
      designerUserId: session.designerUserId,
      screenId: session.screenId,
      reason,
    });
  }

  /**
   * Convenience for socket-disconnect cleanup — the gateway only knows
   * the designer's userId, not the sessionIds. Ends EVERY active session
   * the designer holds, in deterministic insertion order.
   */
  endByDesigner(designerUserId: string, reason: SessionEndReason): void {
    const sessionIds = this.byDesigner.get(designerUserId);
    if (!sessionIds || sessionIds.size === 0) {
      return;
    }
    // Snapshot to a plain array — `end()` mutates the Set, and iterating a
    // Set while it's being mutated is undefined behaviour by the spec.
    const snapshot = Array.from(sessionIds);
    for (const sessionId of snapshot) {
      this.end(sessionId, reason);
    }
  }

  /**
   * Returns every active session the designer holds, in insertion order.
   * Empty array when the designer has no active sessions — callers should
   * branch on `length`, not on null.
   */
  getByDesigner(designerUserId: string): ReadonlyArray<PreviewSession> {
    const sessionIds = this.byDesigner.get(designerUserId);
    if (!sessionIds || sessionIds.size === 0) {
      return [];
    }
    const out: PreviewSession[] = [];
    for (const sessionId of sessionIds) {
      const session = this.sessions.get(sessionId);
      if (session) {
        out.push(session);
      }
    }
    return out;
  }

  getByScreen(screenId: string): PreviewSession | null {
    const sessionId = this.byScreen.get(screenId);
    if (sessionId === undefined) {
      return null;
    }
    return this.sessions.get(sessionId) ?? null;
  }

  /**
   * Subscribe to session-end events. Returns an unsubscribe function
   * that removes the listener exactly — repeated unsubscription is a
   * no-op so callers can call it from `onModuleDestroy` without
   * tracking whether they already called it.
   */
  onSessionEnded(cb: (e: SessionEndEvent) => void): () => void {
    this.listeners.push(cb);
    return () => {
      const idx = this.listeners.indexOf(cb);
      if (idx !== -1) {
        this.listeners.splice(idx, 1);
      }
    };
  }

  /**
   * Walk all sessions and force-end any older than `maxDurationMs`.
   * Idempotent and safe to call from any thread (the in-memory map
   * is single-threaded by construction in Node).
   *
   * Visible for tests via the public class — the spec exercises it
   * directly with fake timers.
   */
  evictExpired(): void {
    const now = Date.now();
    const expired: PreviewSession[] = [];
    for (const session of this.sessions.values()) {
      if (now - session.startedAt.getTime() >= this.maxDurationMs) {
        expired.push(session);
      }
    }
    for (const session of expired) {
      this.logger.warn(
        'preview session expired: ' +
          session.sessionId +
          ' (designer=' +
          session.designerUserId +
          ', screen=' +
          session.screenId +
          ', age=' +
          String(now - session.startedAt.getTime()) +
          'ms)',
      );
      this.end(session.sessionId, 'expired');
    }
  }

  /**
   * Single source of truth for the 3-map removal. Every mutation that
   * touches more than one map MUST go through here so the maps cannot
   * drift apart on a partial failure.
   */
  private removeFromIndexes(session: PreviewSession): void {
    this.sessions.delete(session.sessionId);
    // Defensive: only mutate the index entry if it still references
    // *this* session — a future code path that rebinds an index must
    // not be invalidated by a stale `end()`.
    const designerSet = this.byDesigner.get(session.designerUserId);
    if (designerSet) {
      designerSet.delete(session.sessionId);
      if (designerSet.size === 0) {
        this.byDesigner.delete(session.designerUserId);
      }
    }
    if (this.byScreen.get(session.screenId) === session.sessionId) {
      this.byScreen.delete(session.screenId);
    }
  }

  private notifyEnded(event: SessionEndEvent): void {
    // Snapshot the list so a listener that unsubscribes itself during
    // dispatch doesn't shift the iteration index.
    const snapshot = this.listeners.slice();
    for (const cb of snapshot) {
      try {
        cb(event);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'preview session listener threw: ' + err.message,
          err.stack,
        );
      }
    }
  }
}
