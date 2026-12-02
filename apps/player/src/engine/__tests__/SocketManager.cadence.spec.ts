import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

/**
 * Phase 3.3 (docs/PERFORMANCE_PLAN.md) — server-tunable heartbeat cadence.
 *
 * Contract under test (SocketManager):
 *   - Beats fire on the constructor-provided cadence; without one, the 30s
 *     `HEARTBEAT_INTERVAL_MS` fallback applies (pre-config beats).
 *   - `setHeartbeatIntervalSeconds` re-arms the LIVE beat timer when the
 *     value changes (the config-carried retune path), is a strict no-op when
 *     unchanged (no phase reset on every config poll), clamps to the
 *     10..60s bounds (60s is a HARD CAP), and falls back to 30s for
 *     absent/invalid input.
 *
 * Strategy: same seam style as SocketManager.clock.spec.ts — mock the
 * collaborator modules and drive the real timer path under vi.useFakeTimers,
 * counting `emitWithAck('heartbeat', …)` calls.
 */

// ---- Mocks (must come before `import { SocketManager }`) ------------------

interface MockSocket {
  connected: boolean;
  id: string;
  on: Mock;
  off: Mock;
  emitWithAck: Mock;
  disconnect: Mock;
  removeAllListeners: Mock;
  io: { on: Mock; off: Mock; opts: { reconnection: boolean } };
}

let mockSocket: MockSocket;

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => mockSocket),
}));

vi.mock('../../utils/storage', () => ({
  getEffectiveScreenSlug: vi.fn().mockReturnValue(null),
}));

vi.mock('../../utils/device-info', () => ({
  collectDeviceInfo: vi.fn().mockReturnValue({}),
}));

vi.mock('../../utils/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// ---- Now import the thing under test --------------------------------------

import { SocketManager } from '../SocketManager';

function makeMockSocket(): MockSocket {
  return {
    connected: true,
    id: 'mock-socket',
    on: vi.fn(),
    off: vi.fn(),
    emitWithAck: vi.fn(
      async (): Promise<{ accepted: true; serverTime: string }> => ({
        accepted: true,
        serverTime: new Date().toISOString(),
      }),
    ),
    disconnect: vi.fn(),
    removeAllListeners: vi.fn(),
    io: { on: vi.fn(), off: vi.fn(), opts: { reconnection: true } },
  };
}

function beats(): number {
  return mockSocket.emitWithAck.mock.calls.length;
}

describe('SocketManager heartbeat cadence (server-tunable, Phase 3.3)', () => {
  let manager: SocketManager | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    mockSocket = makeMockSocket();
  });

  afterEach(() => {
    manager?.disconnect();
    manager = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeManager(heartbeatIntervalMs?: number): SocketManager {
    manager = new SocketManager({
      url: 'http://localhost:4400',
      token: 'tkn',
      ...(heartbeatIntervalMs !== undefined ? { heartbeatIntervalMs } : {}),
    });
    manager.connect();
    return manager;
  }

  it('falls back to the 30s default when no cadence option is given (pre-config beats)', async () => {
    const m = makeManager();
    m.startHeartbeat();
    await vi.advanceTimersByTimeAsync(0); // immediate first beat
    expect(beats()).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(beats()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(beats()).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(beats()).toBe(4);
  });

  it('uses a config-seeded cadence from the constructor option', async () => {
    const m = makeManager(60_000);
    m.startHeartbeat();
    await vi.advanceTimersByTimeAsync(0);
    expect(beats()).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(beats()).toBe(1); // 30s is only half the 60s cadence
    await vi.advanceTimersByTimeAsync(30_000);
    expect(beats()).toBe(2);
  });

  it('re-arms the LIVE timer when a config-carried cadence change arrives', async () => {
    const m = makeManager(30_000);
    m.startHeartbeat();
    await vi.advanceTimersByTimeAsync(0);
    expect(beats()).toBe(1);

    m.setHeartbeatIntervalSeconds(60);
    // The old 30s interval must be gone…
    await vi.advanceTimersByTimeAsync(30_000);
    expect(beats()).toBe(1);
    // …and the new 60s interval (measured from the re-arm) must fire.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(beats()).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(beats()).toBe(3);
  });

  it('an UNCHANGED cadence is a strict no-op — no phase reset on every config poll', async () => {
    const m = makeManager(30_000);
    m.startHeartbeat();
    await vi.advanceTimersByTimeAsync(0);
    expect(beats()).toBe(1);

    await vi.advanceTimersByTimeAsync(15_000);
    m.setHeartbeatIntervalSeconds(30); // same value — must NOT re-arm
    // Next beat still lands 30s after the previous one (15s from now), not
    // 30s after the set() call.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(beats()).toBe(2);
  });

  it('clamps an over-cap cadence to the 60s HARD CAP', async () => {
    const m = makeManager(30_000);
    m.startHeartbeat();
    await vi.advanceTimersByTimeAsync(0);
    expect(beats()).toBe(1);

    m.setHeartbeatIntervalSeconds(600); // hostile/buggy payload → clamp to 60s
    await vi.advanceTimersByTimeAsync(59_999);
    expect(beats()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(beats()).toBe(2);
    // A 10-minute silence would have violated the offline grace; the clamp
    // keeps beating at 60s.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(beats()).toBe(4);
  });

  it('clamps a sub-floor cadence up to 10s and falls back to 30s for invalid input', async () => {
    const m = makeManager(30_000);
    m.startHeartbeat();
    await vi.advanceTimersByTimeAsync(0);
    expect(beats()).toBe(1);

    m.setHeartbeatIntervalSeconds(1); // → clamped to the 10s floor
    await vi.advanceTimersByTimeAsync(10_000);
    expect(beats()).toBe(2);

    m.setHeartbeatIntervalSeconds(Number.NaN); // invalid → 30s default
    await vi.advanceTimersByTimeAsync(10_000);
    expect(beats()).toBe(2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(beats()).toBe(3);
  });

  it('a retune BEFORE startHeartbeat only stores the cadence (no timer to re-arm)', async () => {
    const m = makeManager(30_000);
    m.setHeartbeatIntervalSeconds(60);
    m.startHeartbeat();
    await vi.advanceTimersByTimeAsync(0);
    expect(beats()).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(beats()).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(beats()).toBe(2);
  });
});
