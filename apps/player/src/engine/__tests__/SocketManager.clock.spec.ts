import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

/**
 * Sprint-1 item 1.1 — NTP-style filtered clock offset.
 *
 * The contract under test (SocketManager.emitHeartbeat):
 *   - Each heartbeat brackets the round trip (t0 emit, t1 ack) and yields a
 *     midpoint sample: offset = serverTime − (t0+t1)/2, rtt = t1 − t0.
 *   - A sliding window keeps the last 8 samples; getClockOffsetMs() returns
 *     the offset of the MINIMUM-RTT sample (spike-immune).
 *   - The FIRST sample still propagates immediately (window of one) so
 *     PlayerEngine's one-shot video-wall reseed latch keeps working.
 *   - onClockOffset receives the FILTERED offset on every successful ack.
 *
 * Strategy: same seam style as the PlayerEngine specs — mock the collaborator
 * modules (socket.io-client, storage, device-info, logger) and drive the
 * private heartbeat path directly. Date.now() is spied so each simulated beat
 * can advance local time by exactly its RTT, making the midpoint math exact:
 * the ack's serverTime is minted at the round-trip midpoint plus the true
 * offset, so the recovered sample offset equals the injected true offset.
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

// ---- Simulated clock -------------------------------------------------------

/** Mutable "local wall clock" the Date.now() spy reads. */
let nowMs = 1_750_000_000_000;
/** RTT the NEXT heartbeat's ack will take (local time advances by this). */
let nextRtt = 0;
/** True server−local offset the NEXT ack's serverTime will encode. */
let nextTrueOffset = 0;

function makeMockSocket(): MockSocket {
  return {
    connected: true,
    id: 'mock-socket',
    on: vi.fn(),
    off: vi.fn(),
    emitWithAck: vi.fn(
      async (): Promise<{ accepted: true; serverTime: string }> => {
        const t0 = nowMs;
        nowMs = t0 + nextRtt; // t1 = t0 + rtt
        // Server clock read at the round-trip midpoint (symmetric path), so
        // the estimator's recovered offset equals nextTrueOffset exactly.
        const serverAtMidpoint = t0 + nextRtt / 2 + nextTrueOffset;
        return {
          accepted: true,
          serverTime: new Date(serverAtMidpoint).toISOString(),
        };
      },
    ),
    disconnect: vi.fn(),
    removeAllListeners: vi.fn(),
    io: { on: vi.fn(), off: vi.fn(), opts: { reconnection: true } },
  };
}

/** Drive one heartbeat through the private path with a chosen rtt/offset. */
async function beat(
  manager: SocketManager,
  rtt: number,
  trueOffset: number,
): Promise<void> {
  nextRtt = rtt;
  nextTrueOffset = trueOffset;
  await (manager as unknown as { emitHeartbeat(): Promise<void> }).emitHeartbeat();
}

// ---- Tests ----------------------------------------------------------------

describe('SocketManager filtered clock offset (min-RTT window)', () => {
  let onClockOffset: Mock;
  let manager: SocketManager;

  beforeEach(() => {
    nowMs = 1_750_000_000_000;
    nextRtt = 0;
    nextTrueOffset = 0;
    mockSocket = makeMockSocket();
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    onClockOffset = vi.fn();
    manager = new SocketManager({
      url: 'http://localhost:4400',
      token: 'tkn',
      onClockOffset: onClockOffset as unknown as (offsetMs: number) => void,
    });
    manager.connect();
  });

  afterEach(() => {
    manager.disconnect();
    vi.restoreAllMocks();
  });

  it('propagates the very first sample immediately (window of one)', async () => {
    expect(manager.getClockOffsetMs()).toBe(0);
    await beat(manager, 100, 5_000);
    expect(manager.getClockOffsetMs()).toBe(5_000);
    expect(onClockOffset).toHaveBeenCalledTimes(1);
    expect(onClockOffset).toHaveBeenCalledWith(5_000);
  });

  it('returns the offset of the MIN-RTT sample across the window', async () => {
    await beat(manager, 200, 1_000);
    await beat(manager, 40, 2_000); // tightest round trip — must win
    await beat(manager, 400, 3_000);
    expect(manager.getClockOffsetMs()).toBe(2_000);
    // The callback reports the filtered value too, not the latest raw sample.
    expect(onClockOffset).toHaveBeenLastCalledWith(2_000);
  });

  it('a single huge-RTT spike does not move the offset', async () => {
    await beat(manager, 50, 1_000);
    expect(manager.getClockOffsetMs()).toBe(1_000);
    // Congested beat: enormous RTT, wildly skewed apparent offset. Under the
    // old raw estimator this would have yanked the clock; the min-RTT filter
    // keeps the trustworthy 50ms sample in charge.
    await beat(manager, 4_000, 987_654);
    expect(manager.getClockOffsetMs()).toBe(1_000);
    expect(onClockOffset).toHaveBeenLastCalledWith(1_000);
  });

  it('evicts the oldest sample after 8 beats and re-selects the min-RTT', async () => {
    // Sample 1: the window's best (rtt 10).
    await beat(manager, 10, 111);
    // Samples 2..8: distinct, worse RTTs.
    for (let i = 0; i < 7; i++) {
      await beat(manager, 100 + i, 200 + i);
    }
    // All 8 samples in the window — sample 1 still wins.
    expect(manager.getClockOffsetMs()).toBe(111);
    // Sample 9 evicts sample 1; the new min-RTT (50) must take over.
    await beat(manager, 50, 555);
    expect(manager.getClockOffsetMs()).toBe(555);
    expect(onClockOffset).toHaveBeenLastCalledWith(555);
  });
});
