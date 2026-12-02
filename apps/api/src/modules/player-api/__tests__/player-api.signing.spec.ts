import 'reflect-metadata';
import type { Repository } from 'typeorm';
import {
  ScreenOrientation,
  ScreenStatus,
} from '@vewport/shared-types';
import type { Request, Response } from 'express';
import type { ConfigService } from '@nestjs/config';
import { PlayerApiController } from '../player-api.controller';
import { PlayerConfigBuilder } from '../player-config.builder';
import { MediaTokenService } from '../../media/services/media-token.service';
import type { PairingService } from '../../pairing/pairing.service';
import type { PlaylistsService } from '../../playlists/playlists.service';
import type { ScreensService } from '../../screens/screens.service';
import type { PlayerPayloadSigner } from '../../media/services/player-payload-signer.service';
import type { EnvConfig } from '../../../config/app.config';
import type { Design } from '../../designs/entities/design.entity';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Screen } from '../../screens/entities/screen.entity';

/** A token-mode MediaTokenService for the 304 path. */
function tokenModeService(): MediaTokenService {
  const values: Record<string, string | undefined> = {
    MEDIA_DELIVERY: 'token',
    MEDIA_URL_SECRET: 'testsecret',
    STORAGE_CDN_URL: 'https://cdn.vewport.com',
  };
  const config = {
    get: (key: string): string | undefined => values[key],
  } as unknown as ConfigService<EnvConfig, true>;
  return new MediaTokenService(config);
}

/** A mock express Response that records setHeader + status calls. */
function makeRes(): {
  res: Response;
  state: { headers: Record<string, string>; statusCode: number | null };
} {
  const state = { headers: {} as Record<string, string>, statusCode: null as number | null };
  const res = {
    setHeader(name: string, value: string): void {
      state.headers[name] = value;
    },
    status(code: number): Response {
      state.statusCode = code;
      return res;
    },
  } as unknown as Response;
  return { res, state };
}

/** A mock express Request carrying an optional If-None-Match header. */
function makeReq(ifNoneMatch?: string): Request {
  return {
    headers: ifNoneMatch ? { 'if-none-match': ifNoneMatch } : {},
  } as unknown as Request;
}

/**
 * Phase 7 — Player /config payload-signing test.
 *
 * The contract under test:
 *   - getConfig assembles a PlayerConfigDto from the screen's resolved
 *     content (design / playlist / livestream / layout) — now via the
 *     injected PlayerConfigBuilder (Issue 2 extraction) — and then runs
 *     it through PlayerPayloadSigner.signPayload before returning.
 *   - This is the seam that swaps every persisted bucket URL inside
 *     opaque canvasData / playlist / layout fields for short-lived
 *     presigned GET URLs without the controller needing to know the
 *     fabric.js plugin schema.
 *
 * We stub everything except the signer call to focus the assertions on
 * the seam itself: signer is invoked once with the assembled config,
 * and its return value is what flows out the bottom. The REAL
 * PlayerConfigBuilder is used (with stubbed repos) so the assembled shape
 * is genuinely produced rather than mocked.
 */

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const SCREEN_ID = '00000000-0000-4000-8000-00000000aaaa';

function makeScreen(): Screen {
  return {
    id: SCREEN_ID,
    organizationId: ORG_ID,
    name: 'Lobby',
    slug: 'lobby-1',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.ONLINE,
    enabled: true,
    lastSeenAt: new Date(),
    lastIp: null,
    userAgent: null,
    tokenHash: 'a'.repeat(64),
    tokenIssuedAt: new Date(),
    currentGroupId: null,
    currentPlaylistId: null,
    metadata: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as Screen;
}

function makeOrg(): Organization {
  return {
    id: ORG_ID,
    name: 'Acme',
    branding: null,
  } as unknown as Organization;
}

function makeController(opts: {
  signedConfigSentinel: { sentinel: true };
  tokenService?: MediaTokenService;
}): {
  controller: PlayerApiController;
  signerCap: { calls: number; lastInput: unknown };
} {
  const signerCap: { calls: number; lastInput: unknown } = {
    calls: 0,
    lastInput: null,
  };

  const screenRepo: Partial<Repository<Screen>> = {
    findOne: (async () => makeScreen()) as Repository<Screen>['findOne'],
    save: (async (s: Screen) => s) as unknown as Repository<Screen>['save'],
  };
  const orgRepo: Partial<Repository<Organization>> = {
    findOne: (async () => makeOrg()) as Repository<Organization>['findOne'],
  };
  const designRepo: Partial<Repository<Design>> = {
    findOne: (async () => null) as Repository<Design>['findOne'],
  };

  const screensService: Partial<ScreensService> = {
    async resolveActiveContentForScreen() {
      return { payload: null, scheduleId: null, nextBoundaryAt: null };
    },
  };

  const playlistsService: Partial<PlaylistsService> = {
    async resolveForPlayer() {
      return null;
    },
  };
  const pairingService: Partial<PairingService> = {};

  const payloadSigner: Partial<PlayerPayloadSigner> = {
    async signPayload<T>(value: T): Promise<T> {
      signerCap.calls++;
      signerCap.lastInput = value;
      // Returning a sentinel object proves the controller honours the
      // signer's output rather than re-emitting the unsigned input.
      return opts.signedConfigSentinel as unknown as T;
    },
  };

  // Real builder (Issue 2 extraction) wired to the stubbed repos +
  // playlists service, so getConfig genuinely assembles the PlayerConfigDto.
  const configBuilder = new PlayerConfigBuilder(
    screenRepo as Repository<Screen>,
    designRepo as Repository<Design>,
    playlistsService as PlaylistsService,
    { get: () => false } as never, // config (VIDEOWALL_CLOCK_SYNC)
    { listOrgFonts: jest.fn(async () => []) } as never, // fonts (ADR 179)
    { listForPlayer: jest.fn(async () => []) } as never, // widgetPlugins (ADR 183)
  );

  const controller = new PlayerApiController(
    pairingService as PairingService,
    screenRepo as Repository<Screen>,
    orgRepo as Repository<Organization>,
    screensService as ScreensService,
    configBuilder,
    payloadSigner as PlayerPayloadSigner,
    opts.tokenService ?? MediaTokenService.disabled(),
    // P2.2 burst-alert — never reached on the getConfig path under test.
    { notifyBurst: jest.fn(async () => undefined) } as never,
    // P3.2 enrollment tokens — never reached on the getConfig path under test.
    {} as never,
    // screenQuota — never reached on the getConfig path under test.
    {} as never,
    // tilePlayer (full fork P3) — never reached on the getConfig path under test.
    {} as never,
    // presence + redis (Phase 3.3 remainder / 4.1) — never reached on getConfig.
    {} as never,
    {} as never,
  );

  return { controller, signerCap };
}

describe('PlayerApiController.getConfig — payload signing seam', () => {
  it('invokes PlayerPayloadSigner.signPayload exactly once with the assembled config', async () => {
    const sentinel = { sentinel: true } as const;
    const { controller, signerCap } = makeController({ signedConfigSentinel: sentinel });

    const screen = makeScreen();
    const { res, state } = makeRes();
    const result = await controller.getConfig(screen, makeReq(), res);

    expect(signerCap.calls).toBe(1);
    // The signer received an object with the PlayerConfigDto shape (we
    // don't pin every field — that would just repeat the controller's
    // own assembly logic — but the screen identity must round-trip).
    expect(signerCap.lastInput).toMatchObject({
      screen: expect.objectContaining({ id: SCREEN_ID }),
      heartbeatIntervalSeconds: 30,
      wsNamespace: '/screens',
    });
    // And the returned `data` is whatever the signer produced, not the
    // unsigned input. The sentinel proves the controller didn't bypass
    // the signer.
    expect(result).toEqual({ success: true, data: sentinel });
    // An ETag is always emitted; never a 304 status on a fresh request.
    expect(state.headers['ETag']).toMatch(/^W\/"cfg-/);
    expect(state.statusCode).toBeNull();
  });
});

describe('PlayerApiController.getConfig — ETag / 304', () => {
  it('presign mode: a matching If-None-Match still returns a freshly-signed 200 (never 304)', async () => {
    const sentinel = { sentinel: true } as const;
    const { controller, signerCap } = makeController({ signedConfigSentinel: sentinel });

    // First fetch to learn the ETag.
    const first = makeRes();
    await controller.getConfig(makeScreen(), makeReq(), first.res);
    const etag = first.state.headers['ETag'];
    expect(etag).toBeDefined();

    // Second fetch with the matching validator — in presign mode the signed
    // URLs rotate, so a 304 would strand the player on expired URLs: must
    // re-sign + 200.
    const second = makeRes();
    const result = await controller.getConfig(makeScreen(), makeReq(etag), second.res);

    expect(second.state.statusCode).toBeNull(); // not 304
    expect(result).toEqual({ success: true, data: sentinel });
    expect(signerCap.calls).toBe(2); // signed both times
  });

  it('token mode: a matching If-None-Match returns 304 with no body and no re-sign', async () => {
    const sentinel = { sentinel: true } as const;
    const { controller, signerCap } = makeController({
      signedConfigSentinel: sentinel,
      tokenService: tokenModeService(),
    });

    // First fetch to learn the ETag (signs once).
    const first = makeRes();
    await controller.getConfig(makeScreen(), makeReq(), first.res);
    const etag = first.state.headers['ETag'];
    expect(etag).toBeDefined();
    expect(signerCap.calls).toBe(1);

    // Second fetch with the matching validator → 304, no body, no second sign.
    const second = makeRes();
    const result = await controller.getConfig(makeScreen(), makeReq(etag), second.res);

    expect(second.state.statusCode).toBe(304);
    expect(result).toBeUndefined();
    expect(signerCap.calls).toBe(1); // NOT re-signed
  });
});
