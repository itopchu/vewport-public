import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import type { Screen } from '../../screens/entities/screen.entity';
import type { ScreensService } from '../../screens/screens.service';
import { ScheduleTickerService } from '../schedule-ticker.service';

/**
 * Role-gating regression tests for the 60s schedule ticker — the single
 * largest idle Postgres consumer (it re-resolves content for every online
 * screen each tick). With BACKGROUND_SCHEDULERS_ENABLED=false the interval
 * must never arm, so a secondary full-app container (the prod recorder)
 * stops running a duplicate fleet-wide sweep.
 */

function makeConfig(schedulersEnabled: boolean): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn((key: string): unknown =>
      key === 'BACKGROUND_SCHEDULERS_ENABLED' ? schedulersEnabled : undefined,
    ),
  } as unknown as ConfigService<EnvConfig, true>;
}

function build(schedulersEnabled: boolean) {
  const screensService = {
    resolveActiveContentForScreen: jest.fn(),
    emitContentUpdatedPayload: jest.fn(),
  } as unknown as ScreensService;
  const screenRepo = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
  };
  const redis = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
  } as unknown as Redis;
  const svc = new ScheduleTickerService(
    screensService,
    screenRepo as unknown as Repository<Screen>,
    redis,
    makeConfig(schedulersEnabled),
  );
  return { svc, screenRepo };
}

describe('ScheduleTickerService — role gating', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('never arms and never touches the DB when BACKGROUND_SCHEDULERS_ENABLED=false', () => {
    jest.useFakeTimers();
    const { svc, screenRepo } = build(false);

    svc.onModuleInit();
    // Past the 500ms boot kick and several 60s intervals.
    jest.advanceTimersByTime(5 * 60_000);

    expect(screenRepo.find).not.toHaveBeenCalled();
    // Idempotent teardown must not throw with nothing armed.
    svc.onApplicationShutdown();
  });

  it('arms by default (flag true): the boot kick queries the screen fleet', () => {
    jest.useFakeTimers();
    const { svc, screenRepo } = build(true);

    svc.onModuleInit();
    jest.advanceTimersByTime(600); // past the 500ms boot kick

    expect(screenRepo.find).toHaveBeenCalledTimes(1);
    svc.onApplicationShutdown();
  });
});
