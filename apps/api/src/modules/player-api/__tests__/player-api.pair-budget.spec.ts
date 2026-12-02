import 'reflect-metadata';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request } from 'express';
import { PlayerApiController } from '../player-api.controller';

/**
 * Targeted unit tests for the pairing-redesign P1.5 global per-code attempt
 * budget on the LEGACY `POST /v1/player/pair` exchange path.
 *
 * The endpoint is IP-throttled per-request, but a publicly-readable on-screen
 * code can be brute-poll-claimed across many IPs — defeating per-IP limits. The
 * per-code budget closes that: it is keyed by the SUBMITTED code's hash (inside
 * PairingService), so it is INDEPENDENT of the client IP and cannot be bypassed
 * by spoofing X-Forwarded-For. On over-cap the live code is invalidated and the
 * call returns 429.
 */
describe('PlayerApiController.pair — P1.5 per-code attempt budget', () => {
  function makeController(
    pairing: Record<string, jest.Mock>,
    burstAlert: Record<string, jest.Mock> = { notifyBurst: jest.fn(async () => undefined) },
  ): PlayerApiController {
    return new PlayerApiController(
      pairing as unknown as never, // pairingService
      {} as never, // screenRepo
      {} as never, // organizationRepo
      {} as never, // screensService
      {} as never, // configBuilder
      {} as never, // payloadSigner
      {} as never, // mediaTokenService
      burstAlert as unknown as never, // pairingBurstAlert (P2.2)
      {} as never, // enrollmentTokens (P3.2) — never reached on the pair path
      {} as never, // screenQuota — pair fails before the mint in these tests
      {} as never, // tilePlayer (full fork P3) — never reached on the screen pair path
      {} as never, // presence (Phase 3.3 remainder) — never reached on the pair path
      {} as never, // redis (4.1 now-playing publish) — never reached on the pair path
    );
  }

  function makeReq(xff: string | undefined): Request {
    return {
      headers: xff ? { 'x-forwarded-for': xff } : {},
      ip: '203.0.113.7',
    } as unknown as Request;
  }

  it('returns 400 (invalid code) while under the per-code budget — no burst alert', async () => {
    const pairing = {
      consume: jest.fn(async () => null),
      recordFailedAttempt: jest.fn(async () => ({ attempts: 1, overCap: false })),
      invalidateCode: jest.fn(async () => undefined),
      // Platform-wide ceiling: well under cap here, so these specs keep
      // exercising the per-code budget in isolation.
      recordGlobalFailure: jest.fn(async () => ({ attempts: 1, overCap: false })),
    };
    const burstAlert = { notifyBurst: jest.fn(async () => undefined) };
    const controller = makeController(pairing, burstAlert);

    await expect(
      controller.pair(makeReq(undefined), { code: 'NPE234' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(pairing.recordFailedAttempt).toHaveBeenCalledWith('NPE234');
    expect(pairing.invalidateCode).not.toHaveBeenCalled();
    // No trip → no alert.
    expect(burstAlert.notifyBurst).not.toHaveBeenCalled();
  });

  it('invalidates the code, returns 429, and fires the burst alert ONCE once the budget is exceeded', async () => {
    const pairing = {
      consume: jest.fn(async () => null),
      recordFailedAttempt: jest.fn(async () => ({ attempts: 9, overCap: true })),
      invalidateCode: jest.fn(async () => undefined),
      // Platform-wide ceiling: well under cap here, so these specs keep
      // exercising the per-code budget in isolation.
      recordGlobalFailure: jest.fn(async () => ({ attempts: 1, overCap: false })),
    };
    const burstAlert = { notifyBurst: jest.fn(async () => undefined) };
    const controller = makeController(pairing, burstAlert);

    let thrown: unknown;
    try {
      await controller.pair(makeReq(undefined), { code: 'NPE234' });
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(pairing.invalidateCode).toHaveBeenCalledWith('NPE234');
    // The burst alert fires exactly once on the trip. The invalid-code path has
    // no resolved screen/org, so it alerts with org=null (anonymous-code debounce).
    expect(burstAlert.notifyBurst).toHaveBeenCalledTimes(1);
    expect(burstAlert.notifyBurst).toHaveBeenCalledWith(null, {
      screenId: undefined,
      screenName: undefined,
      attempts: 9,
    });
  });

  it('keys the budget on the CODE, not the IP — a spoofed X-Forwarded-For does not bypass it', async () => {
    // Three "different IPs" (one spoofing XFF) all hammer the same code. The
    // controller never passes any IP into the budget — only the code — so the
    // recordFailedAttempt arg is identical every time and the shared counter
    // trips on the call that reports overCap. This proves the per-code budget
    // cannot be reset/bypassed by rotating or spoofing the source IP.
    let count = 0;
    const pairing = {
      consume: jest.fn(async () => null),
      recordFailedAttempt: jest.fn(async () => {
        count += 1;
        return { attempts: count, overCap: count > 2 };
      }),
      invalidateCode: jest.fn(async () => undefined),
      // Platform-wide ceiling: well under cap here, so these specs keep
      // exercising the per-code budget in isolation.
      recordGlobalFailure: jest.fn(async () => ({ attempts: 1, overCap: false })),
    };
    const controller = makeController(pairing);

    const reqs = [
      makeReq(undefined), // real IP
      makeReq('66.66.66.66'), // spoofed XFF, attempt #2
      makeReq('77.77.77.77, 88.88.88.88'), // spoofed XFF chain, attempt #3 → over cap
    ];

    const results: string[] = [];
    for (const req of reqs) {
      try {
        await controller.pair(req, { code: 'SHARED' });
        results.push('ok');
      } catch (error: unknown) {
        results.push(
          error instanceof HttpException
            ? String(error.getStatus())
            : 'other',
        );
      }
    }

    // First two are plain 400s; the third trips the per-code cap → 429.
    expect(results).toEqual([
      String(HttpStatus.BAD_REQUEST),
      String(HttpStatus.BAD_REQUEST),
      String(HttpStatus.TOO_MANY_REQUESTS),
    ]);
    // Every increment used the SAME code argument — never an IP.
    expect(pairing.recordFailedAttempt.mock.calls).toEqual([
      ['SHARED'],
      ['SHARED'],
      ['SHARED'],
    ]);
    expect(pairing.invalidateCode).toHaveBeenCalledTimes(1);
    expect(pairing.invalidateCode).toHaveBeenCalledWith('SHARED');
  });
  /**
   * H2 follow-on (2026-07-19) — the platform-wide ceiling.
   *
   * The per-code budget above is keyed on the SUBMITTED code, so an attacker
   * who never repeats a guess never accumulates a count on it. These assert the
   * second, IP- and code-independent counter the controller now consults FIRST.
   */
  it('429s on the platform-wide ceiling even when the per-code budget is untouched', async () => {
    const pairing = {
      consume: jest.fn(async () => null),
      // Every guess is a NEW code, so the per-code budget reports 1/8 forever —
      // exactly the distributed-guessing shape it cannot see.
      recordFailedAttempt: jest.fn(async () => ({ attempts: 1, overCap: false })),
      invalidateCode: jest.fn(async () => undefined),
      recordGlobalFailure: jest.fn(async () => ({ attempts: 501, overCap: true })),
    };
    const burstAlert = { notifyBurst: jest.fn(async () => undefined) };
    const controller = makeController(pairing, burstAlert);

    let thrown: unknown;
    try {
      await controller.pair(makeReq(undefined), { code: 'FRESH1' });
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    // The ceiling short-circuits BEFORE the per-code budget: no live code is
    // burned for a guess that was never a real code, so a flood cannot be used
    // to invalidate other tenants' in-flight codes.
    expect(pairing.invalidateCode).not.toHaveBeenCalled();
  });

  it('checks the platform-wide ceiling on every failed exchange', async () => {
    const pairing = {
      consume: jest.fn(async () => null),
      recordFailedAttempt: jest.fn(async () => ({ attempts: 1, overCap: false })),
      invalidateCode: jest.fn(async () => undefined),
      recordGlobalFailure: jest.fn(async () => ({ attempts: 1, overCap: false })),
    };
    const controller = makeController(pairing);

    await expect(
      controller.pair(makeReq(undefined), { code: 'FRESH2' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Unconditional — a counter only consulted on some paths bounds nothing.
    expect(pairing.recordGlobalFailure).toHaveBeenCalledTimes(1);
  });
});
