import 'reflect-metadata';
import * as bcrypt from 'bcryptjs';
import { ForbiddenException, HttpException, HttpStatus } from '@nestjs/common';
import { PlayerApiController } from '../player-api.controller';
import type { Screen } from '../../screens/entities/screen.entity';
import type { Organization } from '../../organizations/entities/organization.entity';

/**
 * Targeted unit tests for the pairing-redesign P2.4 disconnect-PIN verify
 * endpoint (`POST /v1/player/verify-disconnect-pin`).
 *
 * The endpoint is authenticated by the screen token (ScreenTokenGuard). It
 * bcrypt-compares the pin to the EFFECTIVE stored hash — the screen's own
 * `disconnect_pin_hash` override when set (ADR 175; the org row is then not
 * even read), else the org-level hash — never the plaintext — and is
 * brute-force-capped per SCREEN (Redis) on top of the HTTP throttle. The
 * plaintext PIN is sent only over TLS and never persisted device-side; here
 * we assert the server logic.
 */
describe('PlayerApiController.verifyDisconnectPin — P2.4', () => {
  // bcrypt hash of '1234' (low rounds for test speed; bcrypt.compare verifies it).
  let pinHash: string;
  beforeAll(async () => {
    pinHash = await bcrypt.hash('1234', 4);
  });

  function makeScreen(p: Partial<Screen> = {}): Screen {
    return {
      id: 'screen-1',
      organizationId: 'org-1',
      ...p,
    } as Screen;
  }

  function makeController(
    organization: Organization | null,
    pairing: Record<string, jest.Mock>,
  ): PlayerApiController {
    const organizationRepo = {
      findOne: jest.fn().mockResolvedValue(organization),
    };
    return new PlayerApiController(
      pairing as unknown as never, // pairingService
      {} as never, // screenRepo
      organizationRepo as unknown as never, // organizationRepo
      {} as never, // screensService
      {} as never, // configBuilder
      {} as never, // payloadSigner
      {} as never, // mediaTokenService
      {} as never, // pairingBurstAlert
      {} as never, // enrollmentTokens
      {} as never, // screenQuota
      {} as never, // tilePlayer (full fork P3) — not exercised by disconnect-pin
      {} as never, // presence (Phase 3.3 remainder) — not exercised by disconnect-pin
      {} as never, // redis (4.1 now-playing publish) — not exercised by disconnect-pin
    );
  }

  function makePairing(overCap = false): Record<string, jest.Mock> {
    return {
      recordDisconnectPinAttempt: jest.fn(async () => ({
        attempts: overCap ? 6 : 1,
        overCap,
      })),
      clearDisconnectPinAttempts: jest.fn(async () => undefined),
    };
  }

  it('returns ok:true with the CORRECT pin and clears the attempt counter', async () => {
    const org = { disconnectPinHash: pinHash } as Organization;
    const pairing = makePairing(false);
    const controller = makeController(org, pairing);

    const result = await controller.verifyDisconnectPin(makeScreen(), {
      pin: '1234',
    });

    expect(result).toEqual({ success: true, data: { ok: true } });
    // The attempt slot is reserved before the comparison, then cleared on success.
    expect(pairing.recordDisconnectPinAttempt).toHaveBeenCalledWith('screen-1');
    expect(pairing.clearDisconnectPinAttempts).toHaveBeenCalledWith('screen-1');
  });

  it('rejects a WRONG pin with 403 and does NOT clear the counter', async () => {
    const org = { disconnectPinHash: pinHash } as Organization;
    const pairing = makePairing(false);
    const controller = makeController(org, pairing);

    await expect(
      controller.verifyDisconnectPin(makeScreen(), { pin: '9999' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(pairing.recordDisconnectPinAttempt).toHaveBeenCalledWith('screen-1');
    expect(pairing.clearDisconnectPinAttempts).not.toHaveBeenCalled();
  });

  it('treats an org with NO pin as ok:true (no-op) and burns no attempt slot', async () => {
    const org = { disconnectPinHash: null } as Organization;
    const pairing = makePairing(false);
    const controller = makeController(org, pairing);

    const result = await controller.verifyDisconnectPin(makeScreen(), {
      pin: '1234',
    });

    expect(result).toEqual({ success: true, data: { ok: true } });
    // No PIN → nothing to gate → the attempt cap is never touched.
    expect(pairing.recordDisconnectPinAttempt).not.toHaveBeenCalled();
    expect(pairing.clearDisconnectPinAttempts).not.toHaveBeenCalled();
  });

  describe('per-screen override precedence (ADR 175)', () => {
    let screenPinHash: string;
    beforeAll(async () => {
      screenPinHash = await bcrypt.hash('5678', 4);
    });

    it('verifies against the SCREEN hash and never reads the org when the screen has an override', async () => {
      const pairing = makePairing(false);
      // Org repo would return null — proving it is not consulted.
      const controller = makeController(null, pairing);
      const orgRepoFindOne = (
        controller as unknown as {
          organizationRepo: { findOne: jest.Mock };
        }
      ).organizationRepo.findOne;

      const result = await controller.verifyDisconnectPin(
        makeScreen({ disconnectPinHash: screenPinHash }),
        { pin: '5678' },
      );

      expect(result).toEqual({ success: true, data: { ok: true } });
      expect(orgRepoFindOne).not.toHaveBeenCalled();
      expect(pairing.clearDisconnectPinAttempts).toHaveBeenCalledWith('screen-1');
    });

    it("rejects the ORG pin with 403 when the screen has its own override (screen wins outright)", async () => {
      const org = { disconnectPinHash: pinHash } as Organization; // org pin '1234'
      const pairing = makePairing(false);
      const controller = makeController(org, pairing);

      await expect(
        controller.verifyDisconnectPin(
          makeScreen({ disconnectPinHash: screenPinHash }), // screen pin '5678'
          { pin: '1234' },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(pairing.clearDisconnectPinAttempts).not.toHaveBeenCalled();
    });

    it('falls back to the ORG hash when the screen override is null', async () => {
      const org = { disconnectPinHash: pinHash } as Organization;
      const pairing = makePairing(false);
      const controller = makeController(org, pairing);

      const result = await controller.verifyDisconnectPin(
        makeScreen({ disconnectPinHash: null }),
        { pin: '1234' },
      );

      expect(result).toEqual({ success: true, data: { ok: true } });
      expect(pairing.clearDisconnectPinAttempts).toHaveBeenCalledWith('screen-1');
    });

    it('treats screen NULL + org NULL as ok:true (no effective PIN — no-op, no attempt burned)', async () => {
      const org = { disconnectPinHash: null } as Organization;
      const pairing = makePairing(false);
      const controller = makeController(org, pairing);

      const result = await controller.verifyDisconnectPin(
        makeScreen({ disconnectPinHash: null }),
        { pin: '1234' },
      );

      expect(result).toEqual({ success: true, data: { ok: true } });
      expect(pairing.recordDisconnectPinAttempt).not.toHaveBeenCalled();
    });
  });

  it('returns 429 once the per-screen attempt budget is exhausted (PIN not compared)', async () => {
    const org = { disconnectPinHash: pinHash } as Organization;
    const pairing = makePairing(true); // overCap
    const controller = makeController(org, pairing);

    let thrown: unknown;
    try {
      // Even the CORRECT pin is refused once over cap — the comparison is skipped.
      await controller.verifyDisconnectPin(makeScreen(), { pin: '1234' });
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
    expect(pairing.recordDisconnectPinAttempt).toHaveBeenCalledWith('screen-1');
    expect(pairing.clearDisconnectPinAttempts).not.toHaveBeenCalled();
  });
});
