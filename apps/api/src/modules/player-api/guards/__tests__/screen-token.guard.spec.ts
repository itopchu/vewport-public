import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Repository } from 'typeorm';
import { SCREEN_SLUG_HEADER } from '@vewport/shared-types';
import { ScreenTokenGuard } from '../screen-token.guard';
import { hashToken } from '../../../../common/tokens/screen-token.util';
import type { RecorderTokenService } from '../../recorder-token.service';
import type { RecorderTokenClaims } from '../../recorder-token.service';
import type { Screen } from '../../../screens/entities/screen.entity';

/**
 * Device-token tests use opaque (non-`recv1`) tokens, so the recorder service
 * stub always reports "not a recorder token" and the guard takes the
 * device-token path. The recorder branch has its own coverage.
 */
function makeRecorderTokens(): RecorderTokenService {
  return {
    isRecorderToken: (): boolean => false,
    verify: (): null => null,
  } as unknown as RecorderTokenService;
}

/**
 * Reflector stub — reports whether the resolved handler carries
 * @AllowRecorderGrant(). The device path never reads it, so its value is
 * irrelevant there; it only gates the recorder branch.
 */
function makeReflector(allowRecorder: boolean): Reflector {
  return {
    getAllAndOverride: (): boolean => allowRecorder,
  } as unknown as Reflector;
}

/**
 * Pairing-licensing fix — the ScreenTokenGuard must bind a screen token to
 * the screen slug the player claims its kiosk URL is rendering (X-Screen-Slug
 * header). A token for screen A presented on screen B's URL must fail closed;
 * a request with no header (legacy player bundle) falls back to the
 * token-only lookup so a rolling deploy never drops a paired device.
 */
describe('ScreenTokenGuard — screen URL ↔ token binding', () => {
  const RAW_TOKEN = 'rawscreentoken-guard-fixture-base64url-length-padding-xx';
  const TOKEN_HASH = hashToken(RAW_TOKEN);
  const SCREEN_SLUG = 'lobby-1';

  /**
   * Emulate the DB: return the stored screen only when the lookup matches the
   * token AND (no slug filter OR the slug matches). This is exactly the
   * semantics of `findOne({ where: { tokenHash, slug? } })`.
   */
  function makeRepo(screen: Screen | null): Repository<Screen> {
    return {
      async findOne(args: {
        where: { tokenHash?: string; slug?: string };
      }): Promise<Screen | null> {
        if (!screen) return null;
        const { tokenHash, slug } = args.where;
        if (tokenHash !== screen.tokenHash) return null;
        if (slug !== undefined && slug !== screen.slug) return null;
        return screen;
      },
    } as unknown as Repository<Screen>;
  }

  function makeScreen(): Screen {
    return {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      slug: SCREEN_SLUG,
      tokenHash: TOKEN_HASH,
    } as unknown as Screen;
  }

  function makeContext(headers: Record<string, string>): {
    context: ExecutionContext;
    request: Request;
  } {
    const request = {
      headers: { authorization: 'Bearer ' + RAW_TOKEN, ...headers },
    } as unknown as Request;
    const context = {
      switchToHttp: () => ({ getRequest: <T>(): T => request as unknown as T }),
    } as unknown as ExecutionContext;
    return { context, request };
  }

  it('passes and binds the screen when the slug header matches the token', async () => {
    const screen = makeScreen();
    const guard = new ScreenTokenGuard(makeRepo(screen), makeRecorderTokens(), makeReflector(false));
    const { context, request } = makeContext({ [SCREEN_SLUG_HEADER]: SCREEN_SLUG });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.screen).toBe(screen);
  });

  it('fails closed (401) when the slug header does not match the token', async () => {
    const screen = makeScreen();
    const guard = new ScreenTokenGuard(makeRepo(screen), makeRecorderTokens(), makeReflector(false));
    const { context, request } = makeContext({ [SCREEN_SLUG_HEADER]: 'lobby-2' });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(request.screen).toBeUndefined();
  });

  it('falls back to token-only lookup when the slug header is absent (legacy bundle)', async () => {
    const screen = makeScreen();
    const guard = new ScreenTokenGuard(makeRepo(screen), makeRecorderTokens(), makeReflector(false));
    const { context, request } = makeContext({});

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.screen).toBe(screen);
  });

  it('rejects an invalid token even with a matching-looking slug header', async () => {
    const guard = new ScreenTokenGuard(makeRepo(null), makeRecorderTokens(), makeReflector(false));
    const { context } = makeContext({ [SCREEN_SLUG_HEADER]: SCREEN_SLUG });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects when the Authorization header is missing', async () => {
    const guard = new ScreenTokenGuard(makeRepo(makeScreen()), makeRecorderTokens(), makeReflector(false));
    const request = { headers: {} } as unknown as Request;
    const context = {
      switchToHttp: () => ({ getRequest: <T>(): T => request as unknown as T }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('marks a device grant on the request (screenGrant=device)', async () => {
    const screen = makeScreen();
    const guard = new ScreenTokenGuard(makeRepo(screen), makeRecorderTokens(), makeReflector(false));
    const { context, request } = makeContext({ [SCREEN_SLUG_HEADER]: SCREEN_SLUG });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.screenGrant).toBe('device');
  });
});

/**
 * Recorder grant read-only enforcement (P3): a `recv1.` recorder token is
 * capability-scoped to reading a screen's content. It must be ACCEPTED only on
 * handlers annotated @AllowRecorderGrant() (the `GET /player/config` content
 * path) and 403'd on every other ScreenTokenGuard route (heartbeat, snapshot,
 * analytics, diagnostics, disconnect-PIN) so it can never perform a write.
 */
describe('ScreenTokenGuard — recorder grant is read-only', () => {
  const RECORDER_TOKEN = 'recv1.opaque-recorder-grant-fixture';
  const SCREEN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const ORG_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const SCREEN_SLUG = 'lobby-1';

  function makeRecorderTokens(): RecorderTokenService {
    return {
      isRecorderToken: (t: string): boolean => t.startsWith('recv1.'),
      verify: (): RecorderTokenClaims =>
        ({ screenId: SCREEN_ID, orgId: ORG_ID }) as RecorderTokenClaims,
    } as unknown as RecorderTokenService;
  }

  function makeScreen(): Screen {
    return {
      id: SCREEN_ID,
      organizationId: ORG_ID,
      slug: SCREEN_SLUG,
    } as unknown as Screen;
  }

  /** Emulate `findOne({ where: { id, organizationId } })` (org-scoped). */
  function makeRepo(screen: Screen | null): Repository<Screen> {
    return {
      async findOne(args: {
        where: { id?: string; organizationId?: string };
      }): Promise<Screen | null> {
        if (!screen) return null;
        const { id, organizationId } = args.where;
        if (id !== screen.id || organizationId !== screen.organizationId) {
          return null;
        }
        return screen;
      },
    } as unknown as Repository<Screen>;
  }

  function makeContext(): { context: ExecutionContext; request: Request } {
    const request = {
      headers: { authorization: 'Bearer ' + RECORDER_TOKEN },
    } as unknown as Request;
    const context = {
      switchToHttp: () => ({ getRequest: <T>(): T => request as unknown as T }),
      getHandler: () => function handler(): void {},
      getClass: () => class Controller {},
    } as unknown as ExecutionContext;
    return { context, request };
  }

  it('allows a recorder token on an @AllowRecorderGrant() route and marks screenGrant=recorder', async () => {
    const screen = makeScreen();
    const guard = new ScreenTokenGuard(makeRepo(screen), makeRecorderTokens(), makeReflector(true));
    const { context, request } = makeContext();

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.screen).toBe(screen);
    expect(request.screenGrant).toBe('recorder');
  });

  it('403s a recorder token on a NON-annotated (write) route', async () => {
    const screen = makeScreen();
    const guard = new ScreenTokenGuard(makeRepo(screen), makeRecorderTokens(), makeReflector(false));
    const { context } = makeContext();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('401s a recorder token whose screen is not found (before the read-only check)', async () => {
    const guard = new ScreenTokenGuard(makeRepo(null), makeRecorderTokens(), makeReflector(true));
    const { context } = makeContext();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
