import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request, Response } from 'express';
import type { Redis } from 'ioredis';
import { Repository, type QueryDeepPartialEntity } from 'typeorm';
import {
  ScreenStatus,
  type ApiSuccessResponse,
  type DeviceAuthScreensResponse,
  type DevicePairingChooseOnDevice,
  type VerifyDisconnectPinResponse,
} from '@vewport/shared-types';
import * as bcrypt from 'bcryptjs';
import {
  generateScreenToken,
  hashToken,
} from '../../common/tokens/screen-token.util';
import {
  REDIS_CLIENT,
  SCREEN_NOW_PLAYING_CHANNEL,
  type ScreenNowPlayingMessage,
} from '../../redis/redis.constants';
import { Organization } from '../organizations/entities/organization.entity';
import { EnrollmentTokenService } from '../organizations/services/enrollment-token.service';
import { Screen } from '../screens/entities/screen.entity';
import {
  PairingService,
  type DeviceAuthSession,
} from '../pairing/pairing.service';
import { ScreensService } from '../screens/screens.service';
import {
  HEARTBEAT_DB_WRITE_EVERY_N_BEATS,
  ScreenPresenceService,
  toNowPlayingEventPlayhead,
} from '../screens/gateways/screen-presence.service';
import { ScreenQuotaService } from '../screens/screen-quota.service';
import { PairingBurstAlertService } from '../screens/services/pairing-burst-alert.service';
import { PlayerConfigEtagCacheService } from '../screens/services/player-config-etag-cache.service';
import { PlayerConfigBuilder } from './player-config.builder';
import { TilePlayerService } from './tile-player.service';
import { AllowRecorderGrant } from './decorators/allow-recorder-grant.decorator';
import { CurrentScreen } from './decorators/current-screen.decorator';
import { CurrentTile } from './decorators/current-tile.decorator';
import { CurrentDeviceAuth } from './decorators/current-device-auth.decorator';
import { DeviceAuthBindDto } from './dto/device-auth.dto';
import { DeviceAuthSessionGuard } from './guards/device-auth-session.guard';
import { DevicePairingCodeResponseDto } from './dto/device-pairing-code-response.dto';
import { EnrollDto } from './dto/enroll.dto';
import { HeartbeatDto } from './dto/heartbeat.dto';
import { PairResponseDto } from './dto/pair-response.dto';
import { PairDto } from './dto/pair.dto';
import { PairingStatusDto } from './dto/pairing-status.dto';
import { PlayerConfigDto } from './dto/player-config.dto';
import { VerifyDisconnectPinDto } from './dto/verify-disconnect-pin.dto';
import { ScreenTokenGuard } from './guards/screen-token.guard';
import { TileTokenGuard } from './guards/tile-token.guard';
import { VideoWallTile } from '../video-walls/entities/video-wall-tile.entity';
import { PlayerPayloadSigner } from '../media/services/player-payload-signer.service';
import { MediaTokenService } from '../media/services/media-token.service';
import {
  computeConfigEtag,
  ifNoneMatchSatisfied,
} from './player-config-etag.util';

interface HeartbeatAck {
  accepted: true;
  serverTime: string;
}

/**
 * Body of `POST /v1/player/pairing-status` when the device has not yet been
 * bound. `paired:true` widens to `{ paired:true } & PairResponseDto`; the
 * mutual-confirmation phase-1 state widens to {@link PairingStatusVerifying}.
 */
interface PairingStatusUnpaired {
  paired: false;
}

/**
 * Mutual-confirmation phase-1 state (P2.1): the operator consumed the code and
 * a verification phrase is stashed, awaiting the operator's confirm. The device
 * renders {@link phrase} big. PEEK semantics: returned on EVERY poll until the
 * operator confirms (phrase consumed) or it TTL-expires (falls back to
 * {@link PairingStatusUnpaired}, prompting a fresh code).
 */
interface PairingStatusVerifying {
  paired: false;
  verifying: true;
  phrase: string;
}

function extractRequestMeta(req: Request): { ip: string | null; userAgent: string | null } {
  const forwarded = req.headers['x-forwarded-for'];
  const forwardedIp = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === 'string'
      ? forwarded.split(',')[0]?.trim()
      : undefined;
  const uaHeader = req.headers['user-agent'];
  const ua = Array.isArray(uaHeader) ? uaHeader[0] : uaHeader;
  return {
    ip: forwardedIp ?? req.ip ?? null,
    userAgent: ua ?? null,
  };
}

@Controller('player')
@ApiTags('Player')
export class PlayerApiController {
  private readonly logger = new Logger(PlayerApiController.name);

  constructor(
    private readonly pairingService: PairingService,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(Organization)
    private readonly organizationRepo: Repository<Organization>,
    private readonly screensService: ScreensService,
    private readonly configBuilder: PlayerConfigBuilder,
    private readonly payloadSigner: PlayerPayloadSigner,
    private readonly mediaTokenService: MediaTokenService,
    // P2.2 — best-effort burst-fail owner alert. Exported by ScreensModule
    // (already imported via forwardRef). Fire-and-forget; debounced + dark-safe.
    private readonly pairingBurstAlert: PairingBurstAlertService,
    // P3.2 — no-code provisioning. Exported by OrganizationsModule (imported via
    // forwardRef). Validates + consumes the enrollment token on self-enroll.
    private readonly enrollmentTokens: EnrollmentTokenService,
    // Paired-display quota: the device-typed pair() path mints a token, so it
    // must gate against the paired cap exactly like the dashboard bind paths.
    // ScreenQuotaService is exported by ScreensModule (imported here via
    // forwardRef) and is the single canonical paired-count helper.
    private readonly screenQuota: ScreenQuotaService,
    // Video-wall full fork Phase 3: wall-native TILE pairing. A code consumed as
    // `kind:'tile'` is handed off here so the screen `pair()` path stays
    // untouched. In-module provider (no video-walls module import → no cycle).
    private readonly tilePlayer: TilePlayerService,
    // Phase 3.3 remainder — the HTTP heartbeat records its beat in the SAME
    // Redis presence store the WS gateway uses (authoritative fresh
    // lastSeenAt + playhead; drives the K-decimated DB write below).
    // Exported by ScreensModule (already imported via forwardRef).
    private readonly presence: ScreenPresenceService,
    // Performance Plan 4.1 (API side) — this module must not inject the
    // (unexported) DashboardGateway, so the per-beat `screen:now-playing`
    // push rides the media:status Redis-pub → gateway-subscriber pattern.
    @Inject(REDIS_CLIENT)
    private readonly redis: Redis,
    // Perf 3.6 — per-screen config-ETag fast path (exported by ScreensModule,
    // already imported via forwardRef). Read BEFORE graph resolution in
    // getConfig; the fresh ETag is stored back (with the pre-resolve org
    // epoch) by respondWithConfig. `@Optional()` + appended LAST so the
    // positional constructor mocks in the unit specs stay aligned; always
    // bound in production.
    @Optional()
    private readonly configEtagCache?: PlayerConfigEtagCacheService,
  ) {}

  /**
   * Enforce BOTH failed-exchange budgets. Safe to call on every failed attempt
   * path; below the caps it is a no-op.
   *
   *  1. PLATFORM-WIDE ceiling (IP- and code-independent). Bounds an attacker
   *     who never repeats a guess and rotates source addresses — the case
   *     neither control below can see.
   *  2. P1.5 per-code budget, keyed by the code hash (NOT the client IP), so it
   *     holds across every IP that tries the same publicly-visible code. When
   *     exhausted it invalidates any live code, alerts the owner, and 429s.
   */
  private async enforcePairingAttemptBudget(
    code: string,
    // P2.2 — org/screen context for the burst alert, when known. On the
    // invalid-code path the code never resolved to a screen, so this is omitted
    // and the alert debounces on the (anonymous) code instead.
    burstCtx?: { orgId: string; screenId: string; screenName: string },
  ): Promise<void> {
    // Platform-wide ceiling FIRST, and unconditionally: the per-code budget
    // below only accumulates when the SAME code is retried, so an attacker who
    // never repeats a guess never registers on it. This counter ignores the
    // code and the source address, which is the only shape that bounds
    // distributed guessing. See PairingService.recordGlobalFailure.
    const global = await this.pairingService.recordGlobalFailure();
    if (global.overCap) {
      throw new HttpException(
        'Pairing is temporarily unavailable due to unusual activity. Please try again shortly.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const { attempts, overCap } = await this.pairingService.recordFailedAttempt(
      code,
    );
    if (overCap) {
      await this.pairingService.invalidateCode(code);
      // Fire-and-forget owner alert on the trip (debounced so one burst = one
      // email; dark-safe when no mailer is configured). Never throws — the
      // service guards itself end-to-end. Not awaited, so a slow mailer can't
      // delay the 429 on this already-failing request.
      void this.pairingBurstAlert
        .notifyBurst(burstCtx?.orgId ?? null, {
          screenId: burstCtx?.screenId,
          screenName: burstCtx?.screenName,
          attempts,
        })
        .catch(() => undefined);
      throw new HttpException(
        'Too many pairing attempts for this code. A new code is required.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * Device-initiated pairing (add-first-then-scan flow, Issue 2).
   *
   * An UNPAIRED player calls this on boot to obtain a short, human-readable
   * code + an opaque deviceId. It displays the code (big, plus a locally
   * generated QR) and then polls {@link pairingStatus} with the deviceId. The
   * operator scans / types the code in the dashboard, which binds an
   * already-created screen to this device (`POST /v1/screens/:id/pair-device`)
   * and stashes the resulting token + config under the deviceId. This endpoint
   * is intentionally UNAUTHENTICATED and org-agnostic — the org is bound only
   * at the authenticated dashboard bind. The legacy `POST /v1/player/pair`
   * (operator-shows-code, device-types-it) is preserved untouched.
   */
  @Post('pairing-code')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Device-initiated pairing: issue a short code + opaque deviceId for an unpaired player to display',
  })
  @ApiResponse({ status: 200, description: 'Pairing code + deviceId issued', type: DevicePairingCodeResponseDto })
  async issuePairingCode(): Promise<ApiSuccessResponse<DevicePairingCodeResponseDto>> {
    const issued = await this.pairingService.issueDeviceCode();
    return {
      success: true,
      data: {
        code: issued.code,
        deviceId: issued.deviceId,
        expiresAt: issued.expiresAt.toISOString(),
      },
    };
  }

  /**
   * Polled by an unpaired player after it displays its code. Returns
   * `{ paired:false }` until the operator binds a screen to this deviceId from
   * the dashboard, then returns `{ paired:true } & PairResponseDto` (token +
   * screen + config) exactly once — the claim is single-use (getdel), so the
   * device must persist the token immediately. Unauthenticated by design.
   */
  @Post('pairing-status')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Poll device-initiated pairing status; returns the screen token + config once a dashboard binds this device',
  })
  @ApiResponse({
    status: 200,
    description:
      'Pairing status: paired:false; or (mutual confirmation) paired:false + verifying:true + phrase; or paired:true with the token bundle',
  })
  async pairingStatus(
    @Body() dto: PairingStatusDto,
  ): Promise<
    ApiSuccessResponse<
      | PairingStatusUnpaired
      | PairingStatusVerifying
      | DevicePairingChooseOnDevice
      | ({ paired: true } & PairResponseDto)
    >
  > {
    // Phase 2 / immediate-bind: the token bundle is delivered exactly once
    // (getdel). Checked FIRST so a confirmed device collects its token even if a
    // (now-consumed) phrase momentarily lingered.
    const claim = await this.pairingService.fetchClaim(dto.deviceId);
    if (claim) {
      this.logger.log('Device ' + dto.deviceId + ' collected its pairing claim');
      return { success: true, data: { paired: true, ...claim } };
    }
    // Mutual-confirmation phase 1 (P2.1): when a verification phrase is live the
    // device renders it big and keeps polling. PEEK (get, not getdel) so the
    // phrase repeats on every poll until the operator confirms or it expires —
    // an expired phrase falls back to the plain unpaired state, which prompts
    // the device to re-request a fresh code.
    const phrase = await this.pairingService.peekVerificationPhrase(dto.deviceId);
    if (phrase) {
      return { success: true, data: { paired: false, verifying: true, phrase } };
    }
    // Device-auth choose-on-TV (I-38): an operator approved THIS device's code
    // at /activate. Deliver the device-claim session exactly once (getdel);
    // the device switches to its on-screen picker.
    const deviceAuth = await this.pairingService.fetchDeviceAuthClaim(
      dto.deviceId,
    );
    if (deviceAuth) {
      this.logger.log(
        'Device ' + dto.deviceId + ' collected its device-auth session',
      );
      return {
        success: true,
        data: {
          paired: false,
          chooseOnDevice: true,
          sessionToken: deviceAuth.sessionToken,
          organizationName: deviceAuth.organizationName,
        },
      };
    }
    return { success: true, data: { paired: false } };
  }

  @Post('pair')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Exchange a 6-char pairing code for an opaque screen token',
  })
  @ApiResponse({ status: 200, description: 'Pairing accepted, token issued' })
  @ApiResponse({ status: 400, description: 'Invalid or expired pairing code' })
  async pair(
    @Req() req: Request,
    @Body() dto: PairDto,
  ): Promise<ApiSuccessResponse<PairResponseDto>> {
    const consumed = await this.pairingService.consume(dto.code);
    if (!consumed) {
      // Abuse visibility: a failed exchange is benign in isolation (codes are
      // single-use with a short rotating TTL and the endpoint is IP-throttled,
      // so the 30^6 space is not brute-forceable in-window), but a burst of
      // these from one source is the signature of a guessing attempt — log the
      // IP so it is detectable in the access logs / alerting.
      const { ip } = extractRequestMeta(req);
      this.logger.warn(
        'Pairing exchange rejected (invalid or expired code) from ip=' + (ip ?? 'unknown'),
      );
      // P1.5 global per-code budget: a publicly-readable code can be
      // brute-poll-claimed across many IPs, defeating the per-IP throttle. The
      // budget is keyed by the SUBMITTED code's hash (IP-independent) and
      // self-cleans via the code TTL, so this also catches a single bad code
      // hammered from one source. On over-cap, burn any live code and 429.
      await this.enforcePairingAttemptBudget(dto.code);
      throw new BadRequestException('Invalid or expired pairing code');
    }

    // Video-wall full fork: a `kind:'tile'` code claims a wall tile, not a
    // screen. Branch BEFORE the screen lookup so the screen path below is
    // byte-for-byte unchanged.
    if (consumed.kind === 'tile') {
      return { success: true, data: await this.pairTile(req, dto, consumed) };
    }

    let screen = await this.screenRepo.findOne({
      where: { id: consumed.screenId, organizationId: consumed.organizationId },
    });
    if (!screen) {
      this.logger.warn(
        'Pairing code consumed for missing screen ' +
          consumed.screenId +
          ' in org ' +
          consumed.organizationId,
      );
      throw new BadRequestException('Invalid or expired pairing code');
    }

    // Defense in depth: pair() should only be reachable when the screen is
    // unlocked. The regenerate / unlock paths clear `tokenHash` before
    // issuing a new code, so a non-null hash here means either a race
    // (two devices consumed concurrently) or a stale code from before an
    // older pair completed. Refuse so two devices can never both hold a
    // valid token for the same screen.
    if (screen.tokenHash !== null) {
      this.logger.warn(
        'Refused pair on already-locked screen ' +
          screen.id +
          ' in org ' +
          consumed.organizationId +
          ' — admin must unlock first',
      );
      // Count this failed bind toward the per-code budget. The code itself was
      // already consumed (getdel) so there is nothing live to invalidate, but a
      // burst of these against re-issued codes is still a guessing signal. The
      // screen/org is known here, so the burst alert can name the screen.
      await this.enforcePairingAttemptBudget(dto.code, {
        orgId: screen.organizationId,
        screenId: screen.id,
        screenName: screen.name,
      });
      throw new ForbiddenException(
        'Screen is already paired to another device. Unlock it from the dashboard before re-pairing.',
      );
    }

    let organization = await this.organizationRepo.findOne({
      where: { id: consumed.organizationId },
    });
    if (!organization) {
      this.logger.error(
        'Pairing succeeded but organization ' +
          consumed.organizationId +
          ' is missing — data integrity issue',
      );
      throw new InternalServerErrorException('Organization not found');
    }

    const rawToken = generateScreenToken();
    const tokenHash = hashToken(rawToken);
    const meta = extractRequestMeta(req);

    // Phase 4b per-client ownership: claim the screen for the user
    // who issued this pairing code (carried in the Redis payload).
    // For legacy in-flight codes minted before the migration the
    // payload field is null — the screen would violate the DB-level
    // CHECK constraint CK_screens_owner_iff_paired (token_hash
    // non-null requires created_by_user_id non-null). Refuse with a
    // 400 telling the operator to re-issue the code from the
    // dashboard. Checked BEFORE any token field is stamped.
    if (consumed.issuedByUserId === null) {
      this.logger.warn(
        'Refused pair on screen ' + screen.id +
          ': pairing code was issued before Phase 4b (no issuer user id). ' +
          'Operator must regenerate the code from the dashboard.',
      );
      throw new BadRequestException(
        'Pairing code is from before the ownership update. Generate a new code from the dashboard.',
      );
    }

    let adoptedFromSample = false;
    try {
      const paired = await this.screensService.completeScreenCodePairing(
        consumed.organizationId, screen.id, consumed.issuedByUserId, tokenHash, meta,
      );
      screen = paired.screen;
      organization = paired.organization;
      adoptedFromSample = paired.adoptedFromSample;
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Failed to persist screen pairing', new Error('Sanitized screen pairing failure').stack);
      throw new InternalServerErrorException('Failed to complete pairing');
    }

    if (adoptedFromSample) {
      this.logger.log(
        'event=screen_sample_adopted_on_pair screen_id=' + screen.id +
        ' org_id=' + screen.organizationId,
      );
    }
    this.logger.log('Screen ' + screen.id + ' paired in org ' + screen.organizationId);

    const resolved = await this.screensService.resolveActiveContentForScreen(
      screen.organizationId,
      screen.id,
    );
    const config = await this.configBuilder.buildFromResolved(
      screen,
      organization,
      resolved,
    );

    return {
      success: true,
      data: {
        screen: this.configBuilder.toScreenResponse(screen),
        token: rawToken,
        config,
      },
    };
  }

  /**
   * Video-wall full fork Phase 3: complete a `kind:'tile'` pairing exchange. The
   * guard order mirrors the screen path line-for-line (resolve target → refuse
   * an already-locked target → refuse a pre-ownership code → mint), so a tile
   * pairs under the exact same invariants. The actual quota-gated mint + config
   * build lives in {@link TilePlayerService} (the tile twin of the inline screen
   * mint above). Reached only when the consumed code was minted as a tile code.
   */
  private async pairTile(
    req: Request,
    dto: PairDto,
    consumed: { screenId: string; organizationId: string; issuedByUserId: string | null },
  ): Promise<PairResponseDto> {
    const tile: VideoWallTile | null =
      await this.tilePlayer.findTileForPairing({ ...consumed, kind: 'tile' });
    if (!tile) {
      this.logger.warn(
        'Tile pairing code consumed for missing tile ' +
          consumed.screenId +
          ' in org ' +
          consumed.organizationId,
      );
      throw new BadRequestException('Invalid or expired pairing code');
    }

    // Defense in depth (same as the screen path): pair() is only valid on an
    // unlocked target. A non-null hash means a race or a stale code; refuse so
    // two devices can never both hold a live token for one tile.
    if (tile.tokenHash !== null) {
      this.logger.warn(
        'Refused pair on already-locked tile ' +
          tile.id +
          ' in org ' +
          consumed.organizationId +
          ' — admin must unlock first',
      );
      await this.enforcePairingAttemptBudget(dto.code, {
        orgId: tile.organizationId,
        screenId: tile.id,
        screenName: tile.name,
      });
      throw new ForbiddenException(
        'Tile is already paired to another device. Unlock it from the dashboard before re-pairing.',
      );
    }

    // CK_video_wall_tiles_no_token_without_owner mirrors the screen constraint:
    // a token requires an owner. A legacy code with no issuer can't satisfy it —
    // refuse and ask the operator to re-issue. Checked BEFORE any mint.
    if (consumed.issuedByUserId === null) {
      this.logger.warn(
        'Refused pair on tile ' + tile.id +
          ': pairing code carries no issuer user id. ' +
          'Operator must regenerate the code from the dashboard.',
      );
      throw new BadRequestException(
        'Pairing code is from before the ownership update. Generate a new code from the dashboard.',
      );
    }

    return this.tilePlayer.mintAndBuild(
      tile,
      consumed.issuedByUserId,
      extractRequestMeta(req),
    );
  }

  /**
   * No-code self-enroll (pairing-redesign P3.2). UNAUTHENTICATED + throttled
   * like the other player pairing endpoints.
   *
   * A fresh player that opened an enrollment deep link (`?enroll=<token>`) posts
   * the plaintext token here. We validate + atomically consume it (single-use
   * within the token's `maxUses` budget); on success we create a screen in the
   * token's org and immediately mint + bind a device token, returning the full
   * `{ screen, token, config }` bundle exactly like a successful pairing-status
   * claim. The player persists the token and boots straight to playback — never
   * showing an on-screen code.
   *
   * A consumed / expired / exhausted / unknown token is rejected with 410 Gone
   * (the link is no longer usable). Org authorization is the enrollment token
   * itself (an OWNER/ADMIN minted it), so the pairing kill-switch is N/A here.
   */
  @Post('enroll')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'No-code self-enroll: exchange a one-time enrollment token for a freshly-provisioned screen + its token bundle',
  })
  @ApiResponse({ status: 200, description: 'Screen provisioned + bound; token bundle returned', type: PairResponseDto })
  @ApiResponse({ status: 400, description: 'Malformed enrollment request' })
  @ApiResponse({ status: 410, description: 'Enrollment token is invalid, expired, or already used' })
  async enroll(
    @Req() req: Request,
    @Body() dto: EnrollDto,
  ): Promise<ApiSuccessResponse<PairResponseDto>> {
    const consumed = await this.enrollmentTokens.validateAndConsume(
      dto.enrollmentToken,
    );
    if (!consumed) {
      const { ip } = extractRequestMeta(req);
      this.logger.warn(
        'Enrollment rejected (invalid/expired/exhausted token) from ip=' +
          (ip ?? 'unknown'),
      );
      // 410 Gone: the token is no longer usable (consumed/expired/exhausted) or
      // never existed — a single status keeps the failure non-enumerable.
      throw new HttpException(
        'Enrollment token is invalid, expired, or already used.',
        HttpStatus.GONE,
      );
    }

    const meta = extractRequestMeta(req);
    const name =
      typeof dto.name === 'string' && dto.name.trim().length > 0
        ? dto.name.trim()
        : 'Screen ' + new Date().toISOString().slice(0, 16).replace('T', ' ');

    const bundle = await this.screensService.enrollScreen(
      consumed.organizationId,
      consumed.createdByUserId,
      {
        name,
        orientation: dto.orientation,
        resolutionW: dto.resolutionW,
        resolutionH: dto.resolutionH,
      },
      meta,
    );

    this.logger.log(
      'Screen ' +
        bundle.screen.id +
        ' provisioned via enrollment token ' +
        consumed.enrollmentTokenId +
        ' (org ' +
        consumed.organizationId +
        ') from ip=' +
        (meta.ip ?? 'unknown'),
    );

    return { success: true, data: bundle };
  }

  // ===========================================================================
  // Device-auth choose-on-TV (SECURITY.md I-38). There is NO separate sign-in
  // code: a signed-in operator approves the SAME device pairing code the
  // waiting display shows (`POST /v1/screens/device-auth/approve`), and the
  // pairing-status poll above delivers a short-lived DEVICE-CLAIM session
  // that can ONLY reach the two endpoints below. The operator's own
  // session/JWT never reaches the display.
  // ===========================================================================

  /**
   * The on-TV picker's rows: the approver's org screens with no connected
   * display, under the same claim scope the bind enforces — every listed row
   * is one `device-auth/bind` will accept.
   */
  @Get('device-auth/screens')
  @UseGuards(DeviceAuthSessionGuard)
  @ApiOperation({
    summary:
      "List the approver's unpaired screens for the on-TV picker (device-claim session)",
  })
  @ApiResponse({ status: 200, description: 'Claimable screens returned' })
  @ApiResponse({ status: 401, description: 'Invalid or expired device session' })
  async deviceAuthScreens(
    @CurrentDeviceAuth() session: DeviceAuthSession & { sessionToken: string },
  ): Promise<ApiSuccessResponse<DeviceAuthScreensResponse>> {
    const screens = await this.screensService.listClaimableForDeviceAuth(
      session.organizationId,
      session.userId,
    );
    return {
      success: true,
      data: { screens, organizationName: session.organizationName },
    };
  }

  /**
   * Complete the sign-in: claim an existing unpaired screen (`screenId`) or
   * provision a fresh one (`name` optional — server-named when absent, so a
   * remote-only TV needs no text input). Returns the standard pair bundle
   * synchronously and REVOKES the device-claim session — it is single-bind.
   */
  @Post('device-auth/bind')
  @HttpCode(HttpStatus.OK)
  @UseGuards(DeviceAuthSessionGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Bind this display to a chosen (or freshly provisioned) screen and revoke the device-claim session',
  })
  @ApiResponse({ status: 200, description: 'Screen bound; token bundle returned', type: PairResponseDto })
  @ApiResponse({ status: 400, description: 'Both screenId and name provided' })
  @ApiResponse({ status: 401, description: 'Invalid or expired device session' })
  @ApiResponse({ status: 403, description: 'Pairing is locked, or plan limit reached' })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  @ApiResponse({ status: 409, description: 'Screen is already paired' })
  async deviceAuthBind(
    @Req() req: Request,
    @CurrentDeviceAuth() session: DeviceAuthSession & { sessionToken: string },
    @Body() dto: DeviceAuthBindDto,
  ): Promise<ApiSuccessResponse<PairResponseDto>> {
    if (dto.screenId && dto.name) {
      throw new BadRequestException(
        'Provide either screenId (claim an existing screen) or name (provision a new one), not both',
      );
    }
    const meta = extractRequestMeta(req);
    const bundle = dto.screenId
      ? await this.screensService.claimScreenViaDeviceAuth(
          session.organizationId,
          session.userId,
          dto.screenId,
          session.deviceId,
          meta,
        )
      : await this.screensService.provisionScreenViaDeviceAuth(
          session.organizationId,
          session.userId,
          dto.name,
          meta,
        );
    // Single-bind session: revoke the moment the bind succeeds. Best-effort —
    // the short TTL is the backstop; the bundle is already minted either way.
    await this.pairingService.revokeDeviceAuthSession(
      session.sessionToken,
      session.deviceId,
    );
    return { success: true, data: bundle };
  }

  @Get('config')
  @UseGuards(ScreenTokenGuard)
  @AllowRecorderGrant()
  @ApiOperation({ summary: 'Fetch configuration for the authenticated screen' })
  @ApiResponse({ status: 200, description: 'Player configuration returned' })
  @ApiResponse({ status: 304, description: 'Config unchanged (If-None-Match)' })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
  async getConfig(
    @CurrentScreen() screen: Screen,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiSuccessResponse<PlayerConfigDto> | undefined> {
    // Perf 3.6 — fast path: answer a conditional refetch from the per-screen
    // ETag cache BEFORE any org lookup / graph resolution, flattening the
    // post-deploy reconnect storm. Gated on token mode (the ONLY mode where
    // the shared response tail may 304 — presign URLs rotate per fetch, see
    // respondWithConfig) and on epoch equality with the org's live config
    // epoch (the org-wide invalidation channel: alert lifecycle, org
    // settings). Any miss / mismatch / Redis error falls through to today's
    // full resolve. The 304 is only ever served where the full path would
    // serve it too: every trigger that changes a screen's resolved config
    // invalidates through the gateway emit funnels (per-screen DEL) or the
    // org epoch (see PlayerConfigEtagCacheService).
    let cacheStore: { screenId: string; epoch: number } | null = null;
    if (this.configEtagCache && this.mediaTokenService.isEnabled()) {
      const lookup = await this.configEtagCache.read(
        screen.organizationId,
        screen.id,
      );
      if (lookup.epoch !== null) {
        // Epoch captured BEFORE resolution starts: if an org-wide bump lands
        // mid-resolve, the entry stored by respondWithConfig is already
        // stale on arrival and the next conditional request resolves fresh.
        cacheStore = { screenId: screen.id, epoch: lookup.epoch };
        if (
          lookup.entry !== null &&
          lookup.entry.epoch === lookup.epoch &&
          ifNoneMatchSatisfied(req.headers['if-none-match'], lookup.entry.etag)
        ) {
          this.logger.debug(
            'Config ETag short-circuit (304) for screen ' + screen.id,
          );
          res.setHeader('ETag', lookup.entry.etag);
          res.setHeader('Cache-Control', 'private, no-cache');
          res.status(HttpStatus.NOT_MODIFIED);
          return undefined;
        }
      }
    }

    const organization = await this.organizationRepo.findOne({
      where: { id: screen.organizationId },
    });
    if (!organization) {
      this.logger.error(
        'Screen ' + screen.id + ' has missing org ' + screen.organizationId,
      );
      throw new NotFoundException('Organization not found');
    }
    const resolved = await this.screensService.resolveActiveContentForScreen(
      screen.organizationId,
      screen.id,
    );
    const config = await this.configBuilder.buildFromResolved(
      screen,
      organization,
      resolved,
    );

    return this.respondWithConfig(config, req, res, cacheStore);
  }

  /**
   * Shared config response tail for the screen (`GET /config`) and tile
   * (`GET /tile/config`) endpoints: emit the content-identity ETag, answer a
   * matching `If-None-Match` with 304 (token mode only), else sign every
   * persisted bucket URL and return 200. Extracted so both player surfaces share
   * one ETag/304/signing path with zero drift.
   *
   * Content-identity ETag (Session 6.8 player efficiency): the player polls its
   * ~MB config every 6h + on each content nudge; an unchanged config is a wasted
   * re-download. The weak ETag is computed over the UNSIGNED content. The 304 is
   * gated on TOKEN delivery — token URLs are stable so the cached payload stays
   * valid; in presign mode signed URLs rotate, so a 304 would strand the player
   * on dead URLs (header set for observability, but always a freshly-signed 200).
   *
   * Perf 3.6 — when the SCREEN path passes `cacheStore`, the freshly-computed
   * ETag is written back to the per-screen fast-path cache so the screen's
   * next conditional refetch can 304 without resolving (see getConfig).
   */
  private async respondWithConfig(
    config: PlayerConfigDto,
    req: Request,
    res: Response,
    cacheStore: { screenId: string; epoch: number } | null = null,
  ): Promise<ApiSuccessResponse<PlayerConfigDto> | undefined> {
    const tokenMode = this.mediaTokenService.isEnabled();
    const etag = computeConfigEtag(config, tokenMode ? 'token' : 'presign');
    res.setHeader('ETag', etag);
    // Always revalidate: the player must send If-None-Match rather than serve a
    // stale config from a shared HTTP cache.
    res.setHeader('Cache-Control', 'private, no-cache');
    // Perf 3.6 — persist the freshly-resolved ETag for the screen fast path
    // (before the 304 branch: both the 200 and the resolve-then-304 outcome
    // prove cache = fresh). `cacheStore` carries the org epoch read BEFORE
    // resolution began (getConfig), so an epoch bump that raced this resolve
    // marks the entry stale on arrival. Token-mode + screen path only — the
    // fast path can never answer in presign mode, and the tile endpoint
    // passes no cacheStore. Fire-and-forget; store never throws.
    if (tokenMode && cacheStore !== null) {
      void this.configEtagCache?.store(cacheStore.screenId, etag, cacheStore.epoch);
    }
    if (tokenMode && ifNoneMatchSatisfied(req.headers['if-none-match'], etag)) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }

    // Substitute every persisted bucket URL inside the payload
    // (canvasData blobs, playlist items, video-wall cells, org branding)
    // with a 12h-TTL presigned GET so the player keeps working once
    // the bucket goes private. External URLs (livestream, foreign
    // CDNs) pass through unchanged.
    const signed = await this.payloadSigner.signPayload(config);
    return { success: true, data: signed };
  }

  @Post('heartbeat')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ScreenTokenGuard)
  @ApiOperation({ summary: 'Report liveness and optional device telemetry' })
  @ApiResponse({ status: 200, description: 'Heartbeat accepted' })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
  async heartbeat(
    @Req() req: Request,
    @CurrentScreen() screen: Screen,
    @Body() dto: HeartbeatDto,
  ): Promise<ApiSuccessResponse<HeartbeatAck>> {
    try {
      HeartbeatDto.validateDeviceInfoSize(dto.deviceInfo);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      throw new BadRequestException(err.message);
    }

    const meta = extractRequestMeta(req);
    const now = new Date();
    const status = dto.status ?? ScreenStatus.ONLINE;

    // Phase 3.3 remainder — split the presence-owned `playhead` key out of
    // the free-form deviceInfo bag BEFORE the jsonb merge (mirrors the WS
    // gateway): the playhead rides Redis presence and never re-enters the
    // screens row's metadata column.
    let rawPlayhead: unknown = null;
    let metadataRest: Record<string, unknown> | undefined;
    if (dto.deviceInfo && typeof dto.deviceInfo === 'object') {
      const { playhead, ...rest } = dto.deviceInfo as Record<string, unknown>;
      rawPlayhead = playhead ?? null;
      metadataRest = Object.keys(rest).length > 0 ? rest : undefined;
    }

    // Presence beat — the authoritative FRESH store, updated on EVERY beat.
    // recordBeat never throws (Redis failures degrade internally and flip
    // `persisted` false, which fails the decimation OPEN below).
    const beat = await this.presence.recordBeat(
      screen.organizationId,
      screen.id,
      { at: now, status, playhead: rawPlayhead },
    );

    // Read-merge-write scoped to the ONE jsonb column this endpoint may touch.
    // The merge base is the guard-loaded row for THIS request, so it is fresh
    // (unlike the WS path's connect-time entity).
    const mergedMetadata = metadataRest
      ? { ...(screen.metadata ?? {}), ...metadataRest }
      : undefined;

    // Phase 3.3 remainder — K-decimated DB write (K = 2: beats 1, 3, 5, …
    // write; see HEARTBEAT_DB_WRITE_EVERY_N_BEATS for the offline-grace
    // staleness invariant). Status TRANSITIONS against the previous presence
    // beat write immediately; an unreadable previous beat or a failed
    // presence write fails OPEN to writing the DB, so decimation can never
    // outlive its Redis source of truth.
    const dbDue =
      !beat.persisted ||
      beat.previous === null ||
      beat.previous.status !== status ||
      (beat.current.beats - 1) % HEARTBEAT_DB_WRITE_EVERY_N_BEATS === 0;
    if (dbDue) {
      try {
        // Targeted update of ONLY the heartbeat-owned columns, mirroring the WS
        // gateway's onHeartbeat: a full `save(screen)` rewrites EVERY column from
        // this request's snapshot and clobbers anything written concurrently —
        // the same clobber class as the "screen preview breaks again" bug.
        // Cast: TypeORM's QueryDeepPartialEntity rejects the jsonb `metadata`
        // column's `Record<string, unknown>` index signature, so type the
        // literal explicitly. The runtime shape is a valid partial of Screen.
        const heartbeatUpdate: QueryDeepPartialEntity<Screen> = {
          lastSeenAt: now,
          status,
          lastIp: meta.ip,
          userAgent: meta.userAgent,
          ...(mergedMetadata !== undefined
            ? {
                metadata:
                  mergedMetadata as QueryDeepPartialEntity<Screen>['metadata'],
              }
            : {}),
        };
        await this.screenRepo.update(
          { id: screen.id, organizationId: screen.organizationId },
          heartbeatUpdate,
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to persist heartbeat for screen ' + screen.id + ': ' + err.message,
          err.stack,
        );
        throw new InternalServerErrorException('Failed to record heartbeat');
      }
    }

    // Performance Plan 4.1 (API side) — push the beat's playhead to the org's
    // dashboard room on EVERY accepted beat, via the media:status Redis-pub
    // pattern (the DashboardGateway subscribes and forwards; this module must
    // not inject it). Built purely from the beat + presence — no content
    // resolution, no extra DB reads. Best-effort: a publish failure must
    // never fail an otherwise-recorded heartbeat.
    const message: ScreenNowPlayingMessage = {
      orgId: screen.organizationId,
      event: {
        screenId: screen.id,
        playhead: toNowPlayingEventPlayhead(beat.current.playhead),
        itemChanged: beat.itemChanged,
        at: now.toISOString(),
      },
    };
    try {
      await this.redis.publish(
        SCREEN_NOW_PLAYING_CHANNEL,
        JSON.stringify(message),
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to publish screen:now-playing for screen ' + screen.id + ': ' + err.message,
      );
    }

    this.logger.log(
      'Heartbeat from screen ' + screen.id + ' status=' + status,
    );

    return {
      success: true,
      data: {
        accepted: true,
        serverTime: now.toISOString(),
      },
    };
  }

  /**
   * Verify the operator-entered disconnect PIN before the on-device disconnect
   * button unpairs a screen (pairing-redesign P2.4; per-screen override per
   * ADR 175).
   *
   * Authenticated by the screen's device token (ScreenTokenGuard). The
   * plaintext PIN arrives ONLY over TLS; we bcrypt-compare it against the
   * EFFECTIVE hash — `screens.disconnect_pin_hash` when the screen carries an
   * override, else the org-level `organizations.disconnect_pin_hash` — and
   * never store/log the plaintext. A screen override short-circuits the org
   * read entirely (one fewer query; the org PIN is ignored for that screen).
   *
   * Brute-force defence is two-layered: the HTTP `@Throttle` here PLUS a
   * per-SCREEN Redis attempt cap (5 / 60s) reserved BEFORE the comparison — once
   * exhausted the call is 429 and the PIN is not even compared, so a short numeric
   * PIN cannot be guessed even across rotated source IPs (the cap is keyed by
   * screen id, not IP).
   *
   * Outcomes:
   *  - NO effective PIN (neither screen nor org) → `{ ok: true }` (200) NO-OP.
   *    Treating it as ok means a stale `disconnectPinRequired` flag on a device
   *    whose PIN was later cleared can never strand the screen — the gate
   *    degrades to "nothing to gate".
   *  - PIN matches         → `{ ok: true }` (200); the attempt counter is cleared.
   *  - PIN does not match   → 403 (the player never receives `ok:false`).
   *  - too many attempts    → 429.
   */
  @Post('verify-disconnect-pin')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ScreenTokenGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Verify the disconnect PIN before the on-device disconnect button unpairs a screen (P2.4)',
  })
  @ApiResponse({ status: 200, description: 'PIN accepted (or org has no PIN — no-op)' })
  @ApiResponse({ status: 401, description: 'Invalid or missing screen token' })
  @ApiResponse({ status: 403, description: 'Incorrect disconnect PIN' })
  @ApiResponse({ status: 429, description: 'Too many disconnect-PIN attempts for this screen' })
  async verifyDisconnectPin(
    @CurrentScreen() screen: Screen,
    @Body() dto: VerifyDisconnectPinDto,
  ): Promise<ApiSuccessResponse<VerifyDisconnectPinResponse>> {
    // ADR 175 precedence: a per-screen PIN override wins outright — the org
    // row is only read when the screen has no override (`?? null` also covers
    // a partial row in tests / a rolling deploy where the column is absent).
    let effectiveHash: string | null = screen.disconnectPinHash ?? null;
    if (effectiveHash === null) {
      const organization = await this.organizationRepo.findOne({
        where: { id: screen.organizationId },
      });
      if (!organization) {
        this.logger.error(
          'Screen ' + screen.id + ' has missing org ' + screen.organizationId,
        );
        throw new NotFoundException('Organization not found');
      }
      effectiveHash = organization.disconnectPinHash;
    }

    // No effective PIN configured → nothing to gate. Return ok so the player's
    // gate is a safe no-op if its config flag drifted. No attempt slot burned.
    if (!effectiveHash) {
      return { success: true, data: { ok: true } };
    }

    // Reserve one per-screen attempt BEFORE comparing — a wrong (or right) PIN
    // both consume a slot, so the budget bounds total verify calls. Over cap →
    // 429 and the PIN is never compared.
    const { overCap } = await this.pairingService.recordDisconnectPinAttempt(
      screen.id,
    );
    if (overCap) {
      this.logger.warn(
        'Refused disconnect-PIN verify for screen ' +
          screen.id +
          ' — attempt budget exhausted',
      );
      throw new HttpException(
        'Too many disconnect-PIN attempts. Try again shortly.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (!(await bcrypt.compare(dto.pin, effectiveHash))) {
      this.logger.warn(
        'Incorrect disconnect PIN for screen ' +
          screen.id +
          ' in org ' +
          screen.organizationId,
      );
      throw new ForbiddenException('Incorrect disconnect PIN');
    }

    // Correct PIN — reset the window so earlier fat-finger attempts don't linger
    // against the operator who just proved knowledge of the PIN.
    await this.pairingService.clearDisconnectPinAttempts(screen.id);
    this.logger.log('Disconnect PIN verified for screen ' + screen.id);
    return { success: true, data: { ok: true } };
  }

  // ===========================================================================
  // Video-wall full fork — wall-native TILE player surface
  //
  // Separate routes behind {@link TileTokenGuard}, so the live screen
  // config/heartbeat hot path is never branched. A paired tile polls config +
  // heartbeats here; the renderer is a pure camera model cropped to the tile's
  // viewport.
  // ===========================================================================

  @Get('tile/config')
  @UseGuards(TileTokenGuard)
  @ApiOperation({
    summary:
      'Fetch configuration for the authenticated video-wall tile (full fork Phase 3)',
  })
  @ApiResponse({ status: 200, description: 'Tile player configuration returned' })
  @ApiResponse({ status: 304, description: 'Config unchanged (If-None-Match)' })
  @ApiResponse({ status: 401, description: 'Invalid or missing tile token' })
  async getTileConfig(
    @CurrentTile() tile: VideoWallTile,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiSuccessResponse<PlayerConfigDto> | undefined> {
    const config = await this.tilePlayer.getConfig(tile);
    return this.respondWithConfig(config, req, res);
  }

  @Post('tile/heartbeat')
  @HttpCode(HttpStatus.OK)
  @UseGuards(TileTokenGuard)
  @ApiOperation({
    summary:
      'Report liveness for the authenticated video-wall tile (full fork Phase 3)',
  })
  @ApiResponse({ status: 200, description: 'Heartbeat accepted' })
  @ApiResponse({ status: 401, description: 'Invalid or missing tile token' })
  async tileHeartbeat(
    @Req() req: Request,
    @CurrentTile() tile: VideoWallTile,
    @Body() dto: HeartbeatDto,
  ): Promise<ApiSuccessResponse<HeartbeatAck>> {
    try {
      HeartbeatDto.validateDeviceInfoSize(dto.deviceInfo);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      throw new BadRequestException(err.message);
    }

    const serverTime = await this.tilePlayer.recordHeartbeat(
      tile,
      dto.status,
      extractRequestMeta(req),
    );

    return {
      success: true,
      data: { accepted: true, serverTime: serverTime.toISOString() },
    };
  }
}
