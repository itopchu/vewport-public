import 'reflect-metadata';
import { HttpException, HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import { ScreenOrientation } from '@vewport/shared-types';
import { PlayerApiController } from '../player-api.controller';
import type { CreateScreenDto } from '../../screens/dto/create-screen.dto';
import type { EnrollDto } from '../dto/enroll.dto';
import type { PairResponseDto } from '../dto/pair-response.dto';

/** Args `PlayerApiController.enroll` passes into `ScreensService.enrollScreen`. */
type EnrollScreenArgs = [
  orgId: string,
  actorId: string,
  dto: CreateScreenDto,
  meta: { ip: string | null; userAgent: string | null },
];

/**
 * Targeted unit tests for the no-code self-enroll endpoint
 * (`POST /v1/player/enroll`, pairing-redesign P3.2).
 *
 * A valid enrollment token is validated + consumed, a screen is provisioned and
 * bound, and the full `{ screen, token, config }` bundle is returned. An
 * invalid/expired/exhausted token is rejected with 410 Gone. The controller must
 * pass the org + minting actor resolved FROM the token into `enrollScreen` — the
 * token is the org-authorization (no JWT on this path).
 */

function makeBundle(): PairResponseDto {
  return {
    screen: { id: 'screen-1' },
    token: 'opaque-screen-token',
    config: {},
  } as unknown as PairResponseDto;
}

function makeReq(): Request {
  return {
    headers: { 'user-agent': 'PlayerTV/1.0' },
    ip: '203.0.113.7',
  } as unknown as Request;
}

function makeController(
  enrollmentTokens: Record<string, jest.Mock>,
  screensService: Record<string, jest.Mock>,
): PlayerApiController {
  return new PlayerApiController(
    {} as never, // pairingService
    {} as never, // screenRepo
    {} as never, // organizationRepo
    screensService as unknown as never, // screensService
    {} as never, // configBuilder
    {} as never, // payloadSigner
    {} as never, // mediaTokenService
    { notifyBurst: jest.fn(async () => undefined) } as never, // pairingBurstAlert
    enrollmentTokens as unknown as never, // enrollmentTokens (P3.2)
    {} as never, // screenQuota — enroll path mints via ScreensService, not here
    {} as never, // tilePlayer (full fork P3) — enroll path is screen-only
    {} as never, // presence (Phase 3.3 remainder) — not exercised by enroll
    {} as never, // redis (4.1 now-playing publish) — not exercised by enroll
  );
}

describe('PlayerApiController.enroll — P3.2 no-code provisioning', () => {
  it('consumes a valid token, provisions + binds a screen, and returns the bundle', async () => {
    const bundle = makeBundle();
    const validateAndConsume = jest.fn(async () => ({
      organizationId: 'org-1',
      enrollmentTokenId: 'etk-1',
      createdByUserId: 'owner-1',
    }));
    const enrollScreen = jest.fn(
      async (..._args: EnrollScreenArgs) => bundle,
    );
    const controller = makeController(
      { validateAndConsume },
      { enrollScreen },
    );

    const dto: EnrollDto = {
      enrollmentToken: 'a-valid-enrollment-token-value',
      name: 'Lobby TV',
      orientation: ScreenOrientation.LANDSCAPE,
      resolutionW: 1920,
      resolutionH: 1080,
    };

    const res = await controller.enroll(makeReq(), dto);

    expect(res.success).toBe(true);
    expect(res.data).toBe(bundle);
    // The token was validated + consumed exactly once.
    expect(validateAndConsume).toHaveBeenCalledTimes(1);
    expect(validateAndConsume).toHaveBeenCalledWith(dto.enrollmentToken);
    // enrollScreen received the org + minting actor RESOLVED FROM the token.
    expect(enrollScreen).toHaveBeenCalledTimes(1);
    const [orgId, actorId, createDto] = enrollScreen.mock.calls[0];
    expect(orgId).toBe('org-1');
    expect(actorId).toBe('owner-1');
    expect(createDto.name).toBe('Lobby TV');
    expect(createDto.orientation).toBe(ScreenOrientation.LANDSCAPE);
  });

  it('auto-names the screen when name is omitted', async () => {
    const validateAndConsume = jest.fn(async () => ({
      organizationId: 'org-1',
      enrollmentTokenId: 'etk-1',
      createdByUserId: 'owner-1',
    }));
    const enrollScreen = jest.fn(
      async (..._args: EnrollScreenArgs) => makeBundle(),
    );
    const controller = makeController(
      { validateAndConsume },
      { enrollScreen },
    );

    await controller.enroll(makeReq(), {
      enrollmentToken: 'a-valid-enrollment-token-value',
    } as EnrollDto);

    const [, , createDto] = enrollScreen.mock.calls[0];
    expect(typeof createDto.name).toBe('string');
    expect(createDto.name.length).toBeGreaterThan(0);
  });

  it('rejects an invalid/expired/exhausted token with 410 Gone and never provisions', async () => {
    const validateAndConsume = jest.fn(async () => null);
    const enrollScreen = jest.fn(async () => makeBundle());
    const controller = makeController(
      { validateAndConsume },
      { enrollScreen },
    );

    await expect(
      controller.enroll(makeReq(), {
        enrollmentToken: 'spent-or-bogus-token-value',
      } as EnrollDto),
    ).rejects.toMatchObject({
      // HttpException with status 410.
      status: HttpStatus.GONE,
    });
    expect(validateAndConsume).toHaveBeenCalledTimes(1);
    // No screen is provisioned when the token does not validate.
    expect(enrollScreen).not.toHaveBeenCalled();
  });

  it('surfaces a 410 as an HttpException (not a generic error)', async () => {
    const controller = makeController(
      { validateAndConsume: jest.fn(async () => null) },
      { enrollScreen: jest.fn() },
    );
    await expect(
      controller.enroll(makeReq(), {
        enrollmentToken: 'spent-token-value-1234',
      } as EnrollDto),
    ).rejects.toBeInstanceOf(HttpException);
  });
});
