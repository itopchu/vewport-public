import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

/**
 * Sprint-4 item 4.1 — playhead telemetry inside the heartbeat.
 *
 * The contract under test (SocketManager.emitHeartbeat):
 *   - When the options carry a `getPlayhead` sampler, it is invoked once per
 *     beat and a non-null sample rides INSIDE the beat's `deviceInfo` bag
 *     under the `playhead` key (free-form ScreenMetadata — the gateway merges
 *     deviceInfo verbatim into the screen's jsonb metadata, so no API/schema
 *     change is involved).
 *   - A null sample ships an EXPLICIT `playhead: null` tombstone (Sprint 4.5
 *     W4): the gateway spread-merges deviceInfo into the screen's jsonb
 *     metadata, so an omitted key would leave the LAST playlist sample
 *     fossilised after the screen switches to design/wall/idle — the null
 *     overwrites it. Only the no-sampler (legacy) payload omits the key.
 *   - A THROWING sampler is contained: the beat still goes out (with the
 *     null tombstone — its state is unknown, which must not read as the old
 *     sample) and a warning is logged — telemetry can never break the
 *     heartbeat.
 *   - A disconnected socket never samples: the beat (and therefore the
 *     watchdog tick the sampler doubles as) is skipped entirely, so a
 *     stalled network can never be read as a stalled renderer.
 *
 * Strategy: same seam style as SocketManager.clock.spec.ts — mock the
 * collaborator modules (socket.io-client, storage, device-info, logger) and
 * drive the private heartbeat path directly.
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
  // Fresh object per call — the playhead merge mutates the returned bag, so a
  // shared literal would leak one beat's playhead into the next.
  collectDeviceInfo: vi.fn(() => ({ appVersion: '0.0.0-test' })),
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

import { SocketManager, type PlayerPlayheadSample } from '../SocketManager';
import { logger } from '../../utils/logger';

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

/** Drive one heartbeat through the private path. */
async function beat(manager: SocketManager): Promise<void> {
  await (manager as unknown as { emitHeartbeat(): Promise<void> }).emitHeartbeat();
}

type HeartbeatPayload = {
  status: string;
  deviceInfo: Record<string, unknown>;
};

function lastHeartbeatPayload(): HeartbeatPayload {
  const calls = mockSocket.emitWithAck.mock.calls;
  const last = calls[calls.length - 1] as [string, HeartbeatPayload];
  expect(last[0]).toBe('heartbeat');
  return last[1];
}

describe('SocketManager heartbeat playhead telemetry', () => {
  let manager: SocketManager | null;

  beforeEach(() => {
    mockSocket = makeMockSocket();
    manager = null;
  });

  afterEach(() => {
    manager?.disconnect();
    vi.clearAllMocks();
  });

  function connect(getPlayhead?: () => PlayerPlayheadSample | null): SocketManager {
    manager = new SocketManager({
      url: 'http://localhost:4400',
      token: 'tkn',
      ...(getPlayhead ? { getPlayhead } : {}),
    });
    manager.connect();
    return manager;
  }

  it('ships a non-null sample inside deviceInfo.playhead, alongside the base fields', async () => {
    const sample: PlayerPlayheadSample = {
      itemId: 'item-7',
      index: 2,
      elapsedMs: 4_321,
      lastAdvanceAtMs: 1_750_000_000_000,
    };
    const getPlayhead = vi.fn(() => sample);
    const m = connect(getPlayhead);

    await beat(m);

    expect(getPlayhead).toHaveBeenCalledTimes(1);
    const payload = lastHeartbeatPayload();
    expect(payload.deviceInfo['appVersion']).toBe('0.0.0-test');
    expect(payload.deviceInfo['playhead']).toEqual(sample);
  });

  it('ships an explicit null TOMBSTONE when the sampler returns null (stale-metadata overwrite)', async () => {
    const getPlayhead = vi.fn((): PlayerPlayheadSample | null => null);
    const m = connect(getPlayhead);

    await beat(m);

    expect(getPlayhead).toHaveBeenCalledTimes(1);
    const payload = lastHeartbeatPayload();
    // The key MUST be present with an explicit null — the gateway's spread
    // merge only overwrites the previous sample when the key ships.
    expect('playhead' in payload.deviceInfo).toBe(true);
    expect(payload.deviceInfo['playhead']).toBeNull();
  });

  it('omits the key when no sampler is configured (legacy payload unchanged)', async () => {
    const m = connect();
    await beat(m);
    const payload = lastHeartbeatPayload();
    expect(payload.deviceInfo).toEqual({ appVersion: '0.0.0-test' });
  });

  it('contains a throwing sampler: the beat still goes out, with the null tombstone', async () => {
    const getPlayhead = vi.fn((): PlayerPlayheadSample | null => {
      throw new Error('sampler exploded');
    });
    const m = connect(getPlayhead);

    await beat(m);

    expect(mockSocket.emitWithAck).toHaveBeenCalledTimes(1);
    const payload = lastHeartbeatPayload();
    // Unknown sampler state must not read as the previous sample either —
    // the tombstone ships here too.
    expect(payload.deviceInfo['playhead']).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('playhead sampler threw'),
    );
  });

  it('never samples while the socket is disconnected (no beat → no watchdog tick)', async () => {
    const getPlayhead = vi.fn((): PlayerPlayheadSample | null => null);
    const m = connect(getPlayhead);
    mockSocket.connected = false;

    await beat(m);

    expect(mockSocket.emitWithAck).not.toHaveBeenCalled();
    expect(getPlayhead).not.toHaveBeenCalled();
  });
});
