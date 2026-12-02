import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../../config/app.config';
import {
  PreviewSessionService,
  SessionAlreadyActiveError,
  type SessionEndEvent,
} from '../preview-session.service';

/**
 * Mint a `ConfigService` stub typed against our `EnvConfig` shape.
 * `PreviewSessionService` only reads `WEBRTC_PREVIEW_MAX_DURATION_SEC`,
 * so a single-key `get` is enough.
 */
function makeConfig(maxSec = 1800): ConfigService<EnvConfig, true> {
  return {
    get: (_key: string): number => maxSec,
  } as unknown as ConfigService<EnvConfig, true>;
}

describe('PreviewSessionService', () => {
  it('start() tracks the session and indexes by designer + screen', () => {
    const svc = new PreviewSessionService(makeConfig());

    const { sessionId } = svc.start('user-1', 'screen-1');

    expect(typeof sessionId).toBe('string');
    expect(sessionId.length).toBeGreaterThan(0);

    const byDesigner = svc.getByDesigner('user-1');
    expect(byDesigner).toHaveLength(1);
    expect(byDesigner[0]?.sessionId).toBe(sessionId);
    expect(byDesigner[0]?.screenId).toBe('screen-1');

    const byScreen = svc.getByScreen('screen-1');
    expect(byScreen).not.toBeNull();
    expect(byScreen?.sessionId).toBe(sessionId);
    expect(byScreen?.designerUserId).toBe('user-1');

    // Unknown designer -> empty array (callers branch on `length`).
    expect(svc.getByDesigner('nobody')).toEqual([]);
    // Unknown screen -> null (callers switch on truthiness).
    expect(svc.getByScreen('no-screen')).toBeNull();
  });

  it('end(sessionId) removes from all maps and notifies listeners', () => {
    const svc = new PreviewSessionService(makeConfig());
    const events: SessionEndEvent[] = [];
    const unsub = svc.onSessionEnded((e) => events.push(e));

    const { sessionId } = svc.start('user-2', 'screen-2');
    svc.end(sessionId, 'player-end');

    // All three indexes must drop the entry — the gateway relies on
    // both byDesigner + byScreen being clear before the next start().
    expect(svc.getByDesigner('user-2')).toEqual([]);
    expect(svc.getByScreen('screen-2')).toBeNull();

    // First end fired exactly one event matching the original session.
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      sessionId,
      designerUserId: 'user-2',
      screenId: 'screen-2',
      reason: 'player-end',
    });

    // end() is idempotent — re-ending the same id is a no-op (no new
    // event), even after the maps have been cleared.
    svc.end(sessionId, 'player-end');
    expect(events).toHaveLength(1);

    // A fresh start on the same designer must succeed (the previous
    // session is fully gone from all 3 maps).
    expect(() => svc.start('user-2', 'screen-2')).not.toThrow();

    // endByDesigner() routes through the same path and emits a second
    // event for the new session.
    svc.endByDesigner('user-2', 'designer-end');
    expect(events).toHaveLength(2);
    expect(events[1].reason).toBe('designer-end');
    expect(events[1].designerUserId).toBe('user-2');
    expect(events[1].screenId).toBe('screen-2');

    // After unsubscribe, no further events reach the listener.
    unsub();
    svc.start('user-2', 'screen-2');
    svc.endByDesigner('user-2', 'designer-end');
    expect(events).toHaveLength(2);
  });

  it('evictExpired() auto-ends sessions older than the max-duration window', () => {
    jest.useFakeTimers();
    try {
      const svc = new PreviewSessionService(makeConfig(60)); // 60s window
      const events: SessionEndEvent[] = [];
      svc.onSessionEnded((e) => events.push(e));

      // Anchor the clock so startedAt = now.
      jest.setSystemTime(new Date('2026-04-25T12:00:00Z'));
      const { sessionId } = svc.start('user-3', 'screen-3');

      // Advance past the 60s window.
      jest.setSystemTime(new Date('2026-04-25T12:01:30Z'));
      svc.evictExpired();

      expect(svc.getByDesigner('user-3')).toEqual([]);
      expect(svc.getByScreen('screen-3')).toBeNull();
      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({
        sessionId,
        designerUserId: 'user-3',
        screenId: 'screen-3',
        reason: 'expired',
      });

      // A second eviction sweep with no live sessions must be a no-op.
      svc.evictExpired();
      expect(events).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a same-screen reuse by a different designer with SessionAlreadyActiveError', () => {
    const svc = new PreviewSessionService(makeConfig());

    svc.start('user-4', 'screen-4a');

    // Same designer can broadcast to a NEW screen — no longer rejected.
    expect(() => svc.start('user-4', 'screen-4b')).not.toThrow();

    // Both sessions are now active for that designer.
    const sessions = svc.getByDesigner('user-4');
    expect(sessions).toHaveLength(2);
    const screens = sessions.map((s) => s.screenId).sort();
    expect(screens).toEqual(['screen-4a', 'screen-4b']);

    // Same screen held by a different designer is rejected so two
    // designers can't fight for the same screen.
    expect(() => svc.start('user-5', 'screen-4a')).toThrow(
      SessionAlreadyActiveError,
    );
  });

  // ---------------------------------------------------------------------
  // Session 7.1 Track A: multi-screen broadcast
  // ---------------------------------------------------------------------

  it('a designer may broadcast to N screens concurrently', () => {
    const svc = new PreviewSessionService(makeConfig());

    const a = svc.start('user-broadcast', 'screen-A');
    const b = svc.start('user-broadcast', 'screen-B');
    const c = svc.start('user-broadcast', 'screen-C');

    expect(a.sessionId).not.toBe(b.sessionId);
    expect(b.sessionId).not.toBe(c.sessionId);

    const sessions = svc.getByDesigner('user-broadcast');
    expect(sessions).toHaveLength(3);
    const screenIds = sessions.map((s) => s.screenId).sort();
    expect(screenIds).toEqual(['screen-A', 'screen-B', 'screen-C']);

    // Each screen index points to its own session.
    expect(svc.getByScreen('screen-A')?.sessionId).toBe(a.sessionId);
    expect(svc.getByScreen('screen-B')?.sessionId).toBe(b.sessionId);
    expect(svc.getByScreen('screen-C')?.sessionId).toBe(c.sessionId);

    // endByDesigner ends ALL of them in one shot and emits N events.
    const events: SessionEndEvent[] = [];
    svc.onSessionEnded((e) => events.push(e));
    svc.endByDesigner('user-broadcast', 'designer-disconnect');
    expect(events).toHaveLength(3);
    expect(events.every((e) => e.reason === 'designer-disconnect')).toBe(true);
    expect(svc.getByDesigner('user-broadcast')).toEqual([]);
    expect(svc.getByScreen('screen-A')).toBeNull();
    expect(svc.getByScreen('screen-B')).toBeNull();
    expect(svc.getByScreen('screen-C')).toBeNull();
  });

  it('two designers cannot share a screen — second start throws', () => {
    const svc = new PreviewSessionService(makeConfig());

    // Designer-1 grabs screen-shared.
    svc.start('designer-1', 'screen-shared');

    // Designer-2 attempting the same screen is rejected.
    let thrown: unknown = null;
    try {
      svc.start('designer-2', 'screen-shared');
    } catch (err: unknown) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(SessionAlreadyActiveError);
    if (thrown instanceof SessionAlreadyActiveError) {
      expect(thrown.designerUserId).toBe('designer-1');
      expect(thrown.existingScreenId).toBe('screen-shared');
    }

    // Designer-1's session is intact; Designer-2 has none.
    expect(svc.getByDesigner('designer-1')).toHaveLength(1);
    expect(svc.getByDesigner('designer-2')).toEqual([]);

    // Designer-2 can use a DIFFERENT screen instead.
    expect(() => svc.start('designer-2', 'screen-other')).not.toThrow();
    expect(svc.getByDesigner('designer-2')).toHaveLength(1);
  });
});
