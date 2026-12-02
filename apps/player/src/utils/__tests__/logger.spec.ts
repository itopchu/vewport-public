import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';

/**
 * logger.ts — the leveled console gate.
 *
 * Contract under test:
 *   - `debug`/`info` emit only when `env.debugLogging` is truthy
 *     (dev builds, or `VITE_PLAYER_DEBUG=1` in prod).
 *   - `warn`/`error` ALWAYS emit, regardless of the gate, so a 24/7
 *     screen still surfaces actionable problems (and Sentry's console
 *     integration keeps capturing them).
 *   - The gate is re-read on every call (not snapshotted at module
 *     load), so flipping `VITE_PLAYER_DEBUG` is honoured immediately —
 *     here proven by mutating the mock between calls.
 *
 * `../env` is mocked so the test never touches real `import.meta.env`
 * (which would throw in `required()` for the missing VITE_* vars).
 */

const mockEnv = vi.hoisted(() => ({ debugLogging: true }));
vi.mock('../env', () => ({ env: mockEnv }));

import { logger } from '../logger';

describe('logger', () => {
  let debugSpy: MockInstance;
  let infoSpy: MockInstance;
  let warnSpy: MockInstance;
  let errorSpy: MockInstance;

  beforeEach(() => {
    debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mockEnv.debugLogging = true;
  });

  it('emits debug/info when debugLogging is on', () => {
    mockEnv.debugLogging = true;
    logger.debug('[sc-player] d', 1);
    logger.info('[sc-player] i', 2);
    expect(debugSpy).toHaveBeenCalledWith('[sc-player] d', 1);
    expect(infoSpy).toHaveBeenCalledWith('[sc-player] i', 2);
  });

  it('suppresses debug/info when debugLogging is off (prod)', () => {
    mockEnv.debugLogging = false;
    logger.debug('[sc-player] d');
    logger.info('[sc-player] heartbeat ack serverTime=...');
    expect(debugSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('always emits warn/error regardless of the gate', () => {
    mockEnv.debugLogging = false;
    logger.warn('[sc-player] socket reconnect_error: boom');
    logger.error('[sc-player] handler threw', new Error('x'));
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);

    mockEnv.debugLogging = true;
    logger.warn('still');
    logger.error('still');
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  it('re-reads the gate per call (not cached at import)', () => {
    mockEnv.debugLogging = false;
    logger.info('suppressed');
    expect(infoSpy).not.toHaveBeenCalled();

    mockEnv.debugLogging = true;
    logger.info('now visible');
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(infoSpy).toHaveBeenCalledWith('now visible');
  });

  it('forwards every argument verbatim (thin gate, not a formatter)', () => {
    mockEnv.debugLogging = true;
    const obj = { screenId: 's1' };
    logger.info('[sc-player] content:updated', obj, 42);
    expect(infoSpy).toHaveBeenCalledWith('[sc-player] content:updated', obj, 42);
  });
});
