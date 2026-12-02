import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import { KioskController } from '../kiosk.controller';
import type { KioskService } from '../kiosk.service';

/**
 * `KIOSK_ENABLED` master kill-switch (kiosk PARKED for launch per ADR 160):
 * with the flag OFF (the default) every handler must 404 BEFORE touching the
 * service, so the entire kiosk management surface is indistinguishable from
 * "route not found". With the flag ON the handlers delegate as before. Same
 * dark posture the video-wall fork shipped behind (`VIDEOWALL_TILES`).
 */
describe('KioskController — KIOSK_ENABLED flag gate', () => {
  const ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const SITE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  function makeConfig(enabled: boolean): ConfigService<EnvConfig, true> {
    return {
      get: jest.fn((key: string): unknown =>
        key === 'KIOSK_ENABLED' ? enabled : undefined,
      ),
    } as unknown as ConfigService<EnvConfig, true>;
  }

  function makeService(): KioskService {
    return {
      listApps: jest.fn(async () => []),
    } as unknown as KioskService;
  }

  it('flag OFF → a representative route throws NotFoundException without touching the service', async () => {
    const service = makeService();
    const controller = new KioskController(service, makeConfig(false));

    await expect(controller.listApps(ORG_ID, SITE_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    // The gate fires FIRST — the service must never be reached while parked.
    expect(service.listApps).not.toHaveBeenCalled();
  });

  it('flag ON → the same route delegates to the service and returns the envelope', async () => {
    const service = makeService();
    const controller = new KioskController(service, makeConfig(true));

    const response = await controller.listApps(ORG_ID, SITE_ID);

    expect(response).toEqual({ success: true, data: [] });
    expect(service.listApps).toHaveBeenCalledTimes(1);
    expect(service.listApps).toHaveBeenCalledWith(ORG_ID, SITE_ID);
  });
});
