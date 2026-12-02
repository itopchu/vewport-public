import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import { SCREEN_SLUG_HEADER } from '@vewport/shared-types';
import { hashToken } from '../../../common/tokens/screen-token.util';
import { Screen } from '../../screens/entities/screen.entity';
import { RecorderTokenService } from '../recorder-token.service';
import { ALLOW_RECORDER_GRANT } from '../decorators/allow-recorder-grant.decorator';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      screen?: Screen;
      /**
       * Which credential authenticated this screen request. A `recorder` grant
       * is READ-ONLY (see {@link ScreenTokenGuard}); a `device` grant is the
       * full paired-kiosk token. Handlers/guards downstream can trust this.
       */
      screenGrant?: 'device' | 'recorder';
    }
  }
}

@Injectable()
export class ScreenTokenGuard implements CanActivate {
  private readonly logger = new Logger(ScreenTokenGuard.name);

  constructor(
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    private readonly recorderTokens: RecorderTokenService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const authHeader = request.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string') {
      throw new UnauthorizedException('Missing screen token');
    }
    const [scheme, token] = authHeader.split(' ');
    if (scheme !== 'Bearer' || !token) {
      throw new UnauthorizedException('Invalid authorization header');
    }

    // Screen-capture (SA-16 / ST-11) — the headless recorder presents a
    // short-lived RECORDER grant instead of a device pairing token. It is
    // capability-scoped to exactly one screen, so we resolve that screen by
    // its claims (NOT by a token-hash lookup against `screens.token_hash`) and
    // still enforce the same slug binding. This deliberately authenticates
    // read-only content WITHOUT a real device token; it can never act as a
    // kiosk because it carries no `token_hash`.
    if (this.recorderTokens.isRecorderToken(token)) {
      const authed = await this.authenticateRecorder(request, token);
      // Deny-by-default: a recorder grant is READ-ONLY. It may reach ONLY
      // handlers explicitly annotated @AllowRecorderGrant() (the content path);
      // every other ScreenTokenGuard route (heartbeat, snapshot, analytics,
      // diagnostics, disconnect-PIN) 403s a recorder grant automatically.
      const recorderAllowed = this.reflector.getAllAndOverride<boolean>(
        ALLOW_RECORDER_GRANT,
        [context.getHandler(), context.getClass()],
      );
      if (!recorderAllowed) {
        this.logger.warn(
          'Recorder grant rejected on read-only-violating route ' +
            context.getClass().name +
            '.' +
            context.getHandler().name,
        );
        throw new ForbiddenException('Recorder grant is read-only');
      }
      return authed;
    }

    const tokenHash = hashToken(token);
    // Screen-URL binding (pairing-licensing fix). When the player tells us
    // which screen slug its kiosk URL is rendering, the token must resolve to
    // THAT screen — a token for screen A presented on screen B's URL fails
    // closed. Screen slugs are globally unique, so { tokenHash, slug } pins a
    // single row. When the header is ABSENT (an older player bundle that
    // predates this change) we fall back to the token-only lookup and log,
    // so a rolling deploy never 401s a correctly-paired live device.
    const headerSlug = this.readScreenSlug(request);
    try {
      const where = headerSlug ? { tokenHash, slug: headerSlug } : { tokenHash };
      const screen = await this.screenRepo.findOne({ where });
      if (!screen) {
        if (headerSlug) {
          this.logger.warn(
            'Screen token rejected: token does not match claimed screen slug "' +
              headerSlug +
              '" (URL/token mismatch or invalid token)',
          );
        }
        throw new UnauthorizedException('Invalid screen token');
      }
      if (!headerSlug) {
        this.logger.warn(
          'Screen ' +
            screen.id +
            ' authenticated without ' +
            SCREEN_SLUG_HEADER +
            ' header — legacy player bundle; URL binding not enforced for this request',
        );
      }
      request.screen = screen;
      request.screenGrant = 'device';
      return true;
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Screen token lookup failed: ' + err.message, err.stack);
      throw new UnauthorizedException('Screen token verification failed');
    }
  }

  /**
   * Resolve the screen a verified recorder grant authorises. The grant pins a
   * single `{ screenId, orgId }`, so the lookup is org-scoped (tenant
   * isolation) and, when the headless page echoes its kiosk slug, the screen's
   * slug must match — defence-in-depth identical to the device-token path.
   */
  private async authenticateRecorder(
    request: Request,
    token: string,
  ): Promise<boolean> {
    const claims = this.recorderTokens.verify(token);
    if (!claims) {
      throw new UnauthorizedException('Invalid or expired recorder token');
    }
    const screen = await this.screenRepo.findOne({
      where: { id: claims.screenId, organizationId: claims.orgId },
    });
    if (!screen) {
      this.logger.warn(
        'Recorder token rejected: screen ' + claims.screenId +
          ' not found in org ' + claims.orgId,
      );
      throw new UnauthorizedException('Invalid recorder token');
    }
    const headerSlug = this.readScreenSlug(request);
    if (headerSlug && headerSlug !== screen.slug) {
      this.logger.warn(
        'Recorder token rejected: claimed slug "' + headerSlug +
          '" does not match screen ' + screen.id + ' slug "' + screen.slug + '"',
      );
      throw new UnauthorizedException('Invalid recorder token');
    }
    this.logger.log(
      'Recorder token accepted for screen ' + screen.id + ' (org ' + claims.orgId + ')',
    );
    request.screen = screen;
    request.screenGrant = 'recorder';
    return true;
  }

  /**
   * Read the screen slug the player claims its kiosk URL is rendering, from
   * the {@link SCREEN_SLUG_HEADER} header. Returns null when absent/blank so
   * the caller can fall back to a token-only (legacy) lookup. Header values
   * arrive as string | string[]; we normalise to a trimmed single value.
   */
  private readScreenSlug(request: Request): string | null {
    const raw = request.headers[SCREEN_SLUG_HEADER];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
}
