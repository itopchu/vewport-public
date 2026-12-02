import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import { SitesController } from '../sites.controller';
import type { SitesService } from '../sites.service';
import type { SiteEntity } from '../entities/site.entity';
import type { SiteResponseDto } from '../dto/site-response.dto';
import type { CreateSiteDto } from '../dto/create-site.dto';

/**
 * `KIOSK_ENABLED` master kill-switch on the sites surface (kiosk PARKED for
 * launch per ADR 160). Sites exist only to scope the kiosk layer, so the four
 * MUTATION routes 404 while the flag is off — but `GET /sites` stays live:
 * stale web clients and AddScreenModal read it and must keep degrading
 * gracefully against the default site.
 */
describe('SitesController — KIOSK_ENABLED flag gate', () => {
  const ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  const SITE = {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    organizationId: ORG_ID,
    name: 'HQ',
    isDefault: true,
  } as unknown as SiteEntity;

  const SITE_RESPONSE = {
    id: SITE.id,
    name: 'HQ',
    isDefault: true,
  } as unknown as SiteResponseDto;

  function makeConfig(enabled: boolean): ConfigService<EnvConfig, true> {
    return {
      get: jest.fn((key: string): unknown =>
        key === 'KIOSK_ENABLED' ? enabled : undefined,
      ),
    } as unknown as ConfigService<EnvConfig, true>;
  }

  function makeService(): SitesService {
    return {
      list: jest.fn(async () => [SITE]),
      create: jest.fn(async () => SITE),
      toResponse: jest.fn(() => SITE_RESPONSE),
    } as unknown as SitesService;
  }

  const CREATE_DTO = { name: 'Second location' } as CreateSiteDto;

  it('flag OFF → a mutation route throws NotFoundException without touching the service', async () => {
    const service = makeService();
    const controller = new SitesController(service, makeConfig(false));

    await expect(controller.create(ORG_ID, CREATE_DTO)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(service.create).not.toHaveBeenCalled();
  });

  it('flag OFF → GET /sites stays live (stale clients degrade gracefully)', async () => {
    const service = makeService();
    const controller = new SitesController(service, makeConfig(false));

    const response = await controller.list(ORG_ID);

    expect(response).toEqual({ success: true, data: [SITE_RESPONSE] });
    expect(service.list).toHaveBeenCalledWith(ORG_ID);
  });

  it('flag ON → the mutation route delegates to the service as before', async () => {
    const service = makeService();
    const controller = new SitesController(service, makeConfig(true));

    const response = await controller.create(ORG_ID, CREATE_DTO);

    expect(response).toEqual({ success: true, data: SITE_RESPONSE });
    expect(service.create).toHaveBeenCalledWith(ORG_ID, CREATE_DTO);
  });
});
