import 'reflect-metadata';
import type Redis from 'ioredis';
import type { DataSource, InsertEvent, UpdateEvent } from 'typeorm';
import { LivestreamSnapshotSignalService } from '../workers/livestream-snapshot-signal.service';
import { Screen } from '../../screens/entities/screen.entity';
import {
  LIVESTREAM_OVERRIDE_SIGNAL_KEY,
  LIVESTREAM_OVERRIDE_SIGNAL_TTL_SECONDS,
} from '../workers/livestream-snapshot.constants';

interface RedisStub {
  set: jest.Mock;
  exists: jest.Mock;
}

function makeRedis(): RedisStub {
  return {
    set: jest.fn().mockResolvedValue('OK'),
    exists: jest.fn().mockResolvedValue(0),
  };
}

interface DataSourceStub {
  subscribers: unknown[];
}

function build(redis: RedisStub = makeRedis()) {
  const dataSource: DataSourceStub = { subscribers: [] };
  const svc = new LivestreamSnapshotSignalService(
    dataSource as unknown as DataSource,
    redis as unknown as Redis,
  );
  return { svc, redis, dataSource };
}

describe('LivestreamSnapshotSignalService — subscriber registration', () => {
  it('registers itself on the DataSource and listens to Screen', () => {
    const { svc, dataSource } = build();
    expect(dataSource.subscribers).toContain(svc);
    expect(svc.listenTo()).toBe(Screen);
  });
});

describe('LivestreamSnapshotSignalService.markOverrideActive', () => {
  it('SETs the signal key with the generous TTL', async () => {
    const { svc, redis } = build();

    await svc.markOverrideActive();

    expect(redis.set).toHaveBeenCalledWith(
      LIVESTREAM_OVERRIDE_SIGNAL_KEY,
      '1',
      'EX',
      LIVESTREAM_OVERRIDE_SIGNAL_TTL_SECONDS,
    );
  });

  it('throttles back-to-back re-assertions (heartbeat path stays ~free)', async () => {
    const { svc, redis } = build();

    await svc.markOverrideActive();
    await svc.markOverrideActive();

    expect(redis.set).toHaveBeenCalledTimes(1);
  });

  it('swallows a Redis write failure (a screen save must never fail on it)', async () => {
    const redis = makeRedis();
    redis.set.mockRejectedValueOnce(new Error('redis down'));
    const { svc } = build(redis);

    await expect(svc.markOverrideActive()).resolves.toBeUndefined();
    // The failed write must NOT arm the throttle — the next call retries.
    await svc.markOverrideActive();
    expect(redis.set).toHaveBeenCalledTimes(2);
  });
});

describe('LivestreamSnapshotSignalService.isOverridePossiblyActive', () => {
  it('reports true when the key exists', async () => {
    const redis = makeRedis();
    redis.exists.mockResolvedValue(1);
    const { svc } = build(redis);

    await expect(svc.isOverridePossiblyActive()).resolves.toBe(true);
    expect(redis.exists).toHaveBeenCalledWith(LIVESTREAM_OVERRIDE_SIGNAL_KEY);
  });

  it('reports false when the key is positively absent', async () => {
    const redis = makeRedis();
    redis.exists.mockResolvedValue(0);
    const { svc } = build(redis);

    await expect(svc.isOverridePossiblyActive()).resolves.toBe(false);
  });

  it('FAILS OPEN (true) when Redis is unreadable', async () => {
    const redis = makeRedis();
    redis.exists.mockRejectedValue(new Error('connection refused'));
    const { svc } = build(redis);

    await expect(svc.isOverridePossiblyActive()).resolves.toBe(true);
  });
});

describe('LivestreamSnapshotSignalService — Screen save hooks', () => {
  it('asserts the signal when an updated Screen carries a non-null override', () => {
    const { svc, redis } = build();
    const event = {
      entity: { emergencyOverrideUrl: 'https://alerts.example/feed.m3u8' },
    } as unknown as UpdateEvent<Screen>;

    svc.afterUpdate(event);

    expect(redis.set).toHaveBeenCalledTimes(1);
  });

  it('ignores saves with a null/absent override and query-builder updates (no entity)', () => {
    const { svc, redis } = build();

    svc.afterUpdate({
      entity: { emergencyOverrideUrl: null },
    } as unknown as UpdateEvent<Screen>);
    svc.afterUpdate({ entity: undefined } as unknown as UpdateEvent<Screen>);
    svc.afterInsert({
      entity: { emergencyOverrideUrl: null },
    } as unknown as InsertEvent<Screen>);

    expect(redis.set).not.toHaveBeenCalled();
  });
});
