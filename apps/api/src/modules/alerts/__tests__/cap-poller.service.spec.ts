import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { AlertScope, AlertSeverity, AlertSource } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type { AlertsService } from '../alerts.service';
import { CapPollerService } from '../cap-poller.service';
import type { CapAlert } from '../cap-parser';

/**
 * P2c — CAP poller de-dup vs. broadcast-failure retry.
 *
 * The NX SET on the seen key precedes broadcast(), so a failed broadcast
 * (e.g. an org with zero screens → 400) used to permanently swallow the feed
 * alert: the claim stayed, the next poll skipped it. This spec pins the fix —
 * a 4xx refusal (thrown BEFORE broadcast() persists anything) best-effort
 * DELETEs the seen key so the next poll retries, while a successful broadcast
 * keeps the claim (never re-fires) and an unknown/DB failure ALSO keeps it:
 * broadcast() saves the ACTIVE alert row before the per-screen fan-out, so
 * releasing the claim there could double-fire the same CAP alert.
 */
describe('CapPollerService — seen-key claim vs. broadcast failure', () => {
  const FEED_URL = 'https://alerts.example.gov/cap.xml';
  const ORG = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

  const CONFIG_VALUES: Record<string, string | number | boolean> = {
    CAP_FEED_URL: FEED_URL,
    CAP_TARGET_ORG_ID: ORG,
    CAP_POLL_INTERVAL_MS: 60_000,
    CAP_DEFAULT_DURATION_SEC: 300,
    BACKGROUND_SCHEDULERS_ENABLED: false,
  };

  function capAlert(overrides: Partial<CapAlert> = {}): CapAlert {
    return {
      id: 'https://alerts.example.gov/alert/123',
      title: 'Tornado Warning',
      event: 'Tornado Warning',
      severity: AlertSeverity.CRITICAL,
      areaDesc: 'Example County',
      message: 'A tornado warning is in effect. Take shelter now.',
      ...overrides,
    };
  }

  interface Mocks {
    poller: CapPollerService;
    broadcast: jest.Mock;
    redisSet: jest.Mock;
    redisDel: jest.Mock;
  }

  function setup(
    opts: {
      /** NX SET result: 'OK' = new claim (default), null = already seen. */
      setResult?: 'OK' | null;
      broadcastError?: Error;
      delError?: Error;
    } = {},
  ): Mocks {
    const broadcast = jest.fn(async () => {
      if (opts.broadcastError) throw opts.broadcastError;
      return { id: 'alert-1' };
    });
    const redisSet = jest.fn(async () =>
      opts.setResult === undefined ? 'OK' : opts.setResult,
    );
    const redisDel = jest.fn(async () => {
      if (opts.delError) throw opts.delError;
      return 1;
    });
    const config = {
      get: jest.fn((key: string) => CONFIG_VALUES[key]),
    };
    const poller = new CapPollerService(
      config as unknown as ConfigService<EnvConfig, true>,
      { broadcast } as unknown as AlertsService,
      { set: redisSet, del: redisDel } as unknown as Redis,
    );
    return { poller, broadcast, redisSet, redisDel };
  }

  it('a successful broadcast keeps the seen key (the alert never re-fires)', async () => {
    const m = setup();

    const fired = await m.poller.pollOnce(async () => [capAlert()]);

    expect(fired).toBe(1);
    expect(m.redisSet).toHaveBeenCalledTimes(1);
    expect(m.redisSet).toHaveBeenCalledWith(
      expect.stringMatching(/^cap:seen:/),
      '1',
      'EX',
      24 * 60 * 60,
      'NX',
    );
    expect(m.redisDel).not.toHaveBeenCalled();
    expect(m.broadcast).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({
        scope: AlertScope.ALL,
        severity: AlertSeverity.CRITICAL,
        durationSec: 300,
        autoRestore: true,
      }),
      { userId: null, label: 'CAP feed' },
      AlertSource.CAP,
    );
  });

  it('a 4xx broadcast refusal releases the seen key so the next poll retries', async () => {
    const m = setup({
      // The real-world shape of the swallow: broadcast() rejects a scope that
      // resolves to zero screens with a 400 — thrown before anything persists.
      broadcastError: new BadRequestException(
        'The alert scope resolves to zero screens',
      ),
    });

    const fired = await m.poller.pollOnce(async () => [capAlert()]);

    expect(fired).toBe(0);
    const seenKey = m.redisSet.mock.calls[0][0] as string;
    expect(m.redisDel).toHaveBeenCalledTimes(1);
    expect(m.redisDel).toHaveBeenCalledWith(seenKey);
  });

  it('an unknown (possibly post-persist) failure keeps the claim — no double-fire', async () => {
    const m = setup({
      // A DB error during the per-screen fan-out lands AFTER the ACTIVE alert
      // row is saved; releasing the claim would fire a second alert next poll.
      broadcastError: new Error('connection terminated unexpectedly'),
    });

    const fired = await m.poller.pollOnce(async () => [capAlert()]);

    expect(fired).toBe(0);
    expect(m.redisDel).not.toHaveBeenCalled();
  });

  it('an already-seen alert is skipped without broadcasting or touching the claim', async () => {
    const m = setup({ setResult: null });

    const fired = await m.poller.pollOnce(async () => [capAlert()]);

    expect(fired).toBe(0);
    expect(m.broadcast).not.toHaveBeenCalled();
    expect(m.redisDel).not.toHaveBeenCalled();
  });

  it('the seen-key release is best-effort: a DEL failure never throws out of the poll', async () => {
    const m = setup({
      broadcastError: new BadRequestException('zero screens'),
      delError: new Error('redis gone'),
    });

    await expect(
      m.poller.pollOnce(async () => [capAlert()]),
    ).resolves.toBe(0);
    expect(m.redisDel).toHaveBeenCalledTimes(1);
  });
});
