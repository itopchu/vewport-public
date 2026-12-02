import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { ScreenIdPipe } from './pipes/screen-id.pipe';
import { DeviceAuthApproveDto } from '../player-api/dto/device-auth.dto';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  type BatchConfirmBindingResult,
  type BulkResult,
  type ConfirmBindingResponse,
  type DeviceAuthApproveResponse,
  OrgRole,
  type PairDeviceResponse,
  type PreviewRecording,
  ScreenBulkAction,
  type PaginationMeta,
  type ScheduleRule,
  type ScreenContentPayload,
  type ScreenNowPlaying,
  type ScreenStatsResult,
  SystemRole,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { CurrentMembership } from '../../common/decorators/current-membership.decorator';
import { Org } from '../../common/decorators/org.decorator';
import { RequireScopes } from '../../common/decorators/require-scopes.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RequirePublicationReview } from '../../common/decorators/require-publication-review.decorator';
import { PublicationReviewGuard } from '../../common/guards/publication-review.guard';
import { DualAuthGuard } from '../../common/guards/dual-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ScopesGuard } from '../../common/guards/scopes.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import type { Membership } from '../organizations/entities/membership.entity';
import { SchedulesService } from '../schedules/schedules.service';
import { toScheduleResponse } from '../schedules/dto/schedule-response.dto';
import { BulkScreensDto } from './dto/bulk-screens.dto';
import { AssignPlaylistDto } from './dto/assign-playlist.dto';
import { AssignKioskAppDto } from './dto/assign-kiosk-app.dto';
import { AssignGroupDto } from './dto/assign-group.dto';
import { EmergencyOverrideDto } from './dto/emergency-override.dto';
import { CreateScreenDto } from './dto/create-screen.dto';
import { ListScreensQueryDto } from './dto/list-screens-query.dto';
import { BatchConfirmBindingDto } from './dto/batch-confirm-binding.dto';
import { ConfirmBindingDto } from './dto/confirm-binding.dto';
import { PairDeviceDto } from './dto/pair-device.dto';
import { PairingChallengeDto } from './dto/pairing-challenge.dto';
import { ScreenResponseDto } from './dto/screen-response.dto';
import { SendCommandDto } from './dto/send-command.dto';
import { StartScreenRecordingDto } from './dto/start-screen-recording.dto';
import { UpdateScreenDto } from './dto/update-screen.dto';
import { ScreensService, type ScreenOwnershipScope } from './screens.service';
import { ScreenSnapshotsService } from '../screen-snapshots/screen-snapshots.service';

export interface CreateScreenEnvelope {
  screen: ScreenResponseDto;
  /**
   * `null` when the org-wide pairing lock suppressed the mint for a
   * non-SUPER_ADMIN caller (ADR 175) — the screen exists, but no pairing
   * code was issued; the OWNER unlocks pairing and mints one later.
   */
  pairing: PairingChallengeDto | null;
}

export interface CommandAcceptedEnvelope {
  accepted: true;
}

@Controller('screens')
@ApiTags('Screens')
// DualAuthGuard, not JwtAuthGuard, at the class level: per-method guards
// in NestJS *stack* on top of class-level guards rather than overriding
// them. Pinning JwtAuthGuard here meant the per-method @UseGuards(DualAuthGuard)
// on GET / and GET /:id never got reached — the request 401'd on the
// JWT check first, blocking the documented Odoo / WordPress API-key
// path. DualAuthGuard accepts either a bearer JWT or an X-API-Key
// header, so write endpoints (POST/PATCH/DELETE) still work for the
// dashboard while read endpoints additionally accept API-key auth.
// ScopesGuard is appended LAST so an X-API-Key with zero/read scopes cannot
// reach the write surface: it enforces `@RequireScopes(...)` on the mutating
// handlers below (screens:write, or screens:publish on PUT :id/playlist). It
// returns true when a handler carries no `@RequireScopes` (every GET) and when
// the request is first-party JWT (`req.apiKeyId` absent) — so reads + dashboard
// writes are unaffected. Mirrors the AgentController scope model.
@UseGuards(DualAuthGuard, TenantGuard, RolesGuard, ScopesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class ScreensController {
  constructor(
    private readonly screens: ScreensService,
    private readonly schedulesService: SchedulesService,
    private readonly snapshots: ScreenSnapshotsService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  /**
   * Flag gate for the interactive-kiosk layer (PARKED for launch per ADR
   * 160): throws a 404 unless `KIOSK_ENABLED` is on, so the kiosk-app binding
   * route reads as absent while the layer ships dark. Same posture as
   * {@link KioskController}.
   */
  private assertKioskEnabled(): void {
    if (!this.config.get('KIOSK_ENABLED', { infer: true })) {
      throw new NotFoundException('Not found');
    }
  }

  /**
   * Build the per-client ownership scope from a `CurrentUser`.
   * SUPER_ADMIN bypasses the claim filter so the platform owner can
   * see every client's screens (regulatory requirement, mirrors the
   * Phase 4a media module).
   *
   * Non-SUPER_ADMIN callers see their own claimed screens PLUS the
   * unclaimed pool (createdByUserId IS NULL) — see the
   * {@link ScreenOwnershipScope} doc-block on the service.
   */
  private ownershipFor(user: AuthenticatedUser): ScreenOwnershipScope {
    return {
      userId: user.id,
      isSuperAdmin: user.systemRole === SystemRole.SUPER_ADMIN,
    };
  }

  @Get()
  // Digital signage is org-wide: the dashboard list returns every screen in the
  // active organization regardless of its `siteId` location tag. (A screen still
  // HAS a siteId — set at create / in settings — but the list is not filtered by
  // the active site; only the kiosk system scopes by site.)
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'List screens in the active organization. Accepts either JWT bearer or X-API-Key.',
  })
  @ApiResponse({ status: 200, description: 'Screens returned', type: [ScreenResponseDto] })
  async list(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListScreensQueryDto,
  ): Promise<ApiSuccessResponse<ScreenResponseDto[]> & { meta: PaginationMeta }> {
    const result = await this.screens.findAll(
      orgId,
      query,
      this.ownershipFor(user),
    );
    // List-page snapshot hydration: a single batched pass that signs a read
    // URL only for rows holding a real frame (`available`/`stale`) and caps
    // the per-page sign count — see ScreenSnapshotsService.hydrateMany. Rows
    // without a frame keep the bare `none` block from ScreenResponseDto.from.
    const snapshots = await this.snapshots.hydrateMany(result.data);
    return {
      success: true,
      data: result.data.map((s) => {
        const dto = ScreenResponseDto.from(s);
        const hydrated = snapshots.get(s.id);
        if (hydrated) {
          dto.snapshot = hydrated;
        }
        return dto;
      }),
      meta: result.meta,
    };
  }

  /**
   * Fleet-wide screen status tally for the dashboard's counters + the
   * "needs attention" badge. Tenant- and per-client-ownership-scoped exactly
   * like the list route, but computed with a single grouped COUNT(*) so the
   * numbers stay accurate across the whole fleet without paging every row.
   *
   * MUST be declared BEFORE the `:id` param route below — otherwise Nest's
   * router would capture the literal `stats` segment as an `:id` param and
   * dispatch to `findOne`. (Same single-literal-segment safety as `bulk` /
   * `confirm-bindings`.)
   */
  @Get('stats')
  // Org-wide tally, matching the (org-wide) list: counters cover every screen in
  // the active organization, not just one site.
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Fleet-wide screen status tally (total / online / offline / pairing / error / attention) for the active organization',
  })
  @ApiResponse({ status: 200, description: 'Screen stats returned' })
  async stats(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<ScreenStatsResult>> {
    const data = await this.screens.getStats(orgId, this.ownershipFor(user));
    return { success: true, data };
  }

  /**
   * Device-auth sign-in (TV device-code flow, SECURITY.md I-38) — the
   * dashboard-side APPROVE. The operator saw a short user code on the TV and
   * (usually via the QR deep link to /activate) submits it here; approval pins
   * THIS org + user into a short-lived device-claim session the TV collects on
   * its next poll, then picks a screen on the TV itself. Same roles as
   * pair-device; a failed approve feeds the shared per-code + global failure
   * budgets (429 + code burn on over-cap), and the org-wide pairing lock
   * refuses approval up front (the per-screen override is enforced again at
   * bind).
   *
   * MUST be declared BEFORE the `:id` param route below (same
   * single-literal-segment safety as `stats` / `bulk`; `device-auth` is a
   * two-segment literal so it can never be captured as an `:id`).
   */
  @Post('device-auth/approve')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Approve a device-auth user code shown on a TV — the TV then lists this org’s unpaired screens for on-device selection',
  })
  @ApiResponse({ status: 200, description: 'Request approved; the TV collects its device-claim session on its next poll' })
  @ApiResponse({ status: 400, description: 'Invalid or expired code' })
  @ApiResponse({ status: 403, description: 'Pairing is locked for this workspace' })
  @ApiResponse({ status: 429, description: 'Too many attempts for this code' })
  async approveDeviceAuth(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DeviceAuthApproveDto,
  ): Promise<ApiSuccessResponse<DeviceAuthApproveResponse>> {
    await this.screens.approveDeviceAuthRequest(orgId, user.id, dto.userCode);
    return { success: true, data: { approved: true } };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  // No LimitsGuard: creating an UNPAIRED draft is free. The plan screen cap
  // counts PAIRED displays and is enforced at pair/bind time (ScreenQuotaService).
  @ApiOperation({ summary: 'Create a new screen and issue a pairing code' })
  @ApiResponse({
    status: 201,
    description:
      'Screen created and pairing code issued (pairing is null when the org-wide pairing lock suppressed the mint — ADR 175)',
  })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateScreenDto,
  ): Promise<ApiSuccessResponse<CreateScreenEnvelope>> {
    // ADR 175: the ownership scope carries isSuperAdmin so the service can
    // gate the pairing-code mint under an org-wide pairing lock (mirrors
    // assertPairingAllowed's SUPER_ADMIN bypass).
    const result = await this.screens.create(
      orgId,
      dto,
      user.id,
      this.ownershipFor(user),
    );
    const envelope: CreateScreenEnvelope = {
      screen: ScreenResponseDto.from(result.screen),
      pairing: result.pairing
        ? { code: result.pairing.code, expiresAt: result.pairing.expiresAt }
        : null,
    };
    return { success: true, data: envelope };
  }

  @Post('bulk')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @UseGuards(PublicationReviewGuard)
  @RequirePublicationReview('screen-bulk')
  @ApiResponse({ status: 409, description: 'API-key content/display changes require reviewed publication; force-refresh remains available' })
  @ApiOperation({
    summary:
      'Apply a bulk action (assign-playlist / force-refresh / disable / enable) to a batch of screens',
  })
  @ApiResponse({
    status: 200,
    description:
      'Bulk action processed — body carries per-id success/failure; some ids may have failed',
  })
  async bulk(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BulkScreensDto,
  ): Promise<ApiSuccessResponse<BulkResult>> {
    const result = await this.screens.bulkAction(
      orgId,
      dto.ids,
      dto.action,
      user.id,
      dto.action === ScreenBulkAction.ASSIGN_PLAYLIST
        ? dto.playlistId ?? null
        : null,
      this.ownershipFor(user),
    );
    return { success: true, data: result };
  }

  @Get(':id')
  // Detail read is org-wide: any screen in the active organization is readable
  // regardless of its `siteId` location tag (signage is org-wide).
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Get a single screen by id. Accepts either JWT bearer or X-API-Key.',
  })
  @ApiResponse({ status: 200, description: 'Screen returned', type: ScreenResponseDto })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async findOne(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
  ): Promise<ApiSuccessResponse<ScreenResponseDto>> {
    const screen = await this.screens.findOne(
      orgId,
      id,
      this.ownershipFor(user),
    );
    const dto = ScreenResponseDto.from(screen);
    // Detail-page hydration: mint a short-TTL signed read URL + derive
    // the (fresh|stale|unavailable|none) state. List endpoints intentionally
    // skip this so we don't sign N URLs for an N-row page.
    dto.snapshot = await this.snapshots.hydrate(screen);
    return { success: true, data: dto };
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @UseGuards(PublicationReviewGuard)
  @RequirePublicationReview('screen-patch')
  @ApiResponse({ status: 409, description: 'API-key PATCH only permits name, slug and existing owner-gated pairing/PIN fields' })
  @ApiOperation({ summary: 'Update screen metadata' })
  @ApiResponse({ status: 200, description: 'Screen updated', type: ScreenResponseDto })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async update(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentMembership() membership: Membership,
    @Param('id', ScreenIdPipe) id: string,
    @Body() dto: UpdateScreenDto,
  ): Promise<ApiSuccessResponse<ScreenResponseDto>> {
    // ADR 175: the per-screen pairing-security overrides are OWNER-only,
    // matching their org-level defaults on PATCH /v1/organizations/me (a
    // @Roles(OWNER) route). This route stays OWNER/ADMIN/EDITOR for ordinary
    // metadata, so the gate is FIELD-level: the mere presence of either
    // override key requires OWNER. A platform SUPER_ADMIN bypasses,
    // mirroring the ownership filter. Fails CLOSED before any service call.
    if (
      (dto.pairingLocked !== undefined || dto.disconnectPin !== undefined) &&
      user.systemRole !== SystemRole.SUPER_ADMIN &&
      membership.role !== OrgRole.OWNER
    ) {
      throw new ForbiddenException(
        'Only the organization owner can change pairing security settings for a screen.',
      );
    }
    const updated = await this.screens.update(
      orgId,
      id,
      dto,
      this.ownershipFor(user),
    );
    return { success: true, data: ScreenResponseDto.from(updated) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @RequireScopes('screens:write')
  @ApiOperation({ summary: 'Delete a screen' })
  @ApiResponse({ status: 204, description: 'Screen deleted' })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async remove(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
  ): Promise<void> {
    await this.screens.remove(orgId, id, this.ownershipFor(user));
  }

  @Post(':id/pairing-code')
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({ summary: 'Regenerate the pairing code for a screen' })
  @ApiResponse({ status: 201, description: 'Pairing code issued', type: PairingChallengeDto })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async regeneratePairingCode(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
  ): Promise<ApiSuccessResponse<PairingChallengeDto>> {
    const pairing = await this.screens.regeneratePairingCode(
      orgId,
      id,
      user.id,
      this.ownershipFor(user),
    );
    return { success: true, data: { code: pairing.code, expiresAt: pairing.expiresAt } };
  }

  /**
   * Issue 2 — ADD-FIRST, THEN SCAN. Bind an unpaired device to this screen
   * using the short code the device is displaying. The operator scans the
   * code with a camera (or types it) in the dashboard; the device — which is
   * polling `POST /v1/player/pairing-status` — then receives its token +
   * config. Inverts the legacy "dashboard shows code, device types it" flow,
   * which remains available untouched.
   */
  @Post(':id/pair-device')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({
    summary:
      'Bind an unpaired device (showing a short code) to this screen — the device then receives its token by polling pairing-status',
  })
  @ApiResponse({
    status: 200,
    description:
      'Device bound (bound:true), OR — when mutual confirmation is enabled — the code was consumed and a verification phrase issued (bound:false, verification); confirm via :id/confirm-binding',
  })
  @ApiResponse({ status: 400, description: 'Invalid or expired pairing code' })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  @ApiResponse({ status: 409, description: 'Screen is already paired — unlock it first' })
  async pairDevice(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
    @Body() dto: PairDeviceDto,
  ): Promise<ApiSuccessResponse<PairDeviceResponse>> {
    // The service returns the discriminated union: { bound:true } in the default
    // immediate-bind flow, or { bound:false, verification } when mutual
    // confirmation is on. Passed through 1:1 so the dashboard shows the confirm
    // panel only in the verifying case.
    const result = await this.screens.bindDevice(
      orgId,
      user.id,
      id,
      dto.code,
      { ip: null, userAgent: null },
      this.ownershipFor(user),
    );
    return { success: true, data: result };
  }

  /**
   * Mutual-confirmation pairing — PHASE 2 (pairing-redesign P2.1). Only used
   * when `PAIRING_REQUIRE_CONFIRMATION` is on: after `:id/pair-device` returns a
   * verification phrase, the operator confirms the on-screen phrase matches and
   * the dashboard calls this with the deviceId. The screen token is minted +
   * the owner stamped IN THE SAME save here (never before), then stashed for the
   * polling device to collect. Mirrors `pairDevice`'s roles + ownership scope.
   * No socket kick — the device holds no token/socket until it collects the
   * claim on its next pairing-status poll.
   */
  @Post(':id/confirm-binding')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({
    summary:
      'Confirm a verification phrase and finalize a deferred device binding (mints the screen token)',
  })
  @ApiResponse({ status: 200, description: 'Binding confirmed; token minted' })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  @ApiResponse({
    status: 409,
    description:
      'No verification in progress (phrase expired/never started) or screen already paired',
  })
  async confirmBinding(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
    @Body() dto: ConfirmBindingDto,
  ): Promise<ApiSuccessResponse<ConfirmBindingResponse>> {
    const result = await this.screens.confirmBinding(
      orgId,
      user.id,
      id,
      dto.deviceId,
      { ip: null, userAgent: null },
      this.ownershipFor(user),
    );
    return { success: true, data: result };
  }

  /**
   * BATCH mutual-confirmation finalize (pairing-redesign P2.1). Lets an operator
   * confirm several pending deferred bindings — e.g. every tile of a video wall
   * — in ONE request. Each `{ screenId, deviceId }` runs the EXISTING single
   * {@link confirmBinding} with the identical guards/roles/ownership; one item
   * failing (bad/expired phrase, already paired, not found, forbidden) is
   * isolated in its own per-item result and never aborts the others. A screen
   * outside the caller's org surfaces as that item's `error` (404), never as
   * cross-tenant data. Always 200 — read each entry's `bound`/`error`.
   *
   * A collection-level route (single literal segment after `/screens`, like
   * `bulk`) — it is distinct from every `:id/...` route (which carries an extra
   * path segment), so there is no parameter-capture ambiguity to order around.
   */
  @Post('confirm-bindings')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({
    summary:
      'Batch-confirm several pending verification phrases (e.g. every tile of a video wall) in one request — per-item results, partial failures isolated',
  })
  @ApiResponse({
    status: 200,
    description:
      'Batch processed — body carries one result per item ({ screenId, bound, error? }); some items may have failed without aborting the rest',
  })
  async confirmBindings(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BatchConfirmBindingDto,
  ): Promise<ApiSuccessResponse<BatchConfirmBindingResult>> {
    const result = await this.screens.batchConfirmBinding(
      orgId,
      user.id,
      dto.confirmations,
      { ip: null, userAgent: null },
      this.ownershipFor(user),
    );
    return { success: true, data: result };
  }

  /**
   * Launch-audit "force re-pair" admin lever — revokes the current
   * participation token and issues a fresh pairing code so the operator
   * can re-link the physical screen. Functionally similar to
   * `:id/pairing-code` but the dedicated endpoint surfaces the explicit
   * revocation intent in the audit log and is OWNER/ADMIN only (the
   * regenerate path lets EDITOR rotate self-managed screens).
   */
  @Post(':id/rotate-token')
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @RequireScopes('screens:write')
  @ApiOperation({
    summary:
      'Force re-pair: revoke the current screen token and issue a fresh pairing code',
  })
  @ApiResponse({ status: 201, description: 'Token revoked, pairing code issued', type: PairingChallengeDto })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async rotateToken(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
  ): Promise<ApiSuccessResponse<PairingChallengeDto>> {
    const pairing = await this.screens.rotateToken(
      orgId,
      id,
      user.id,
      this.ownershipFor(user),
    );
    return { success: true, data: { code: pairing.code, expiresAt: pairing.expiresAt } };
  }

  /**
   * Two-step unlock: revoke the current device token and drop the live
   * socket WITHOUT issuing a new pairing code. The caller then decides
   * (in a separate request) whether to mint a fresh code via
   * `POST /:id/pairing-code`. Idempotent — unlocking an already-unlocked
   * screen is a no-op success.
   */
  @Post(':id/unlock')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({
    summary: 'Unlock a paired screen — revoke the device token and drop the live socket',
  })
  @ApiResponse({ status: 200, description: 'Screen unlocked, current device disconnected' })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async unlock(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
  ): Promise<ApiSuccessResponse<{ id: string; locked: boolean }>> {
    const screen = await this.screens.unlockScreen(
      orgId,
      id,
      user.id,
      this.ownershipFor(user),
    );
    return {
      success: true,
      data: { id: screen.id, locked: screen.tokenHash !== null },
    };
  }

  /**
   * Phase 4b — release the per-client claim on a screen. Clears
   * `createdByUserId`, the device token, and the issue timestamp;
   * the screen returns to the unclaimed pool where any org member
   * can issue a fresh pairing code and re-claim it. Kicks the live
   * player socket so the displaced device returns to its pairing
   * input within milliseconds. Idempotent on an already-unclaimed
   * screen.
   */
  @Post(':id/release')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({
    summary:
      'Release the per-client claim — clear the device token AND the owner so another client can re-pair the screen',
  })
  @ApiResponse({ status: 200, description: 'Claim released; screen returned to the unclaimed pool' })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async release(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
  ): Promise<ApiSuccessResponse<{ id: string; claimed: boolean; locked: boolean }>> {
    const screen = await this.screens.releaseClaim(
      orgId,
      id,
      user.id,
      this.ownershipFor(user),
    );
    return {
      success: true,
      data: {
        id: screen.id,
        claimed: screen.createdByUserId !== null,
        locked: screen.tokenHash !== null,
      },
    };
  }

  @Post(':id/command')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({ summary: 'Dispatch a command to the screen' })
  @ApiResponse({ status: 202, description: 'Command accepted for dispatch' })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async sendCommand(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
    @Body() dto: SendCommandDto,
  ): Promise<ApiSuccessResponse<CommandAcceptedEnvelope>> {
    await this.screens.sendCommand(
      orgId,
      id,
      dto.command,
      user.id,
      this.ownershipFor(user),
    );
    return { success: true, data: { accepted: true } };
  }

  @Post(':id/group')
  @UseGuards(PublicationReviewGuard)
  @ApiResponse({ status: 409, description: 'API-key group binding requires reviewed publication' })
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({ summary: 'Assign or clear the current group for a screen' })
  @ApiResponse({ status: 200, description: 'Group assignment updated', type: ScreenResponseDto })
  @ApiResponse({ status: 404, description: 'Screen or group not found in this organization' })
  async assignGroup(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
    @Body() dto: AssignGroupDto,
  ): Promise<ApiSuccessResponse<ScreenResponseDto>> {
    const updated = await this.screens.assignGroup(
      orgId,
      id,
      dto.groupId,
      this.ownershipFor(user),
    );
    return { success: true, data: ScreenResponseDto.from(updated) };
  }

  @Put(':id/playlist')
  @UseGuards(PublicationReviewGuard)
  @ApiResponse({ status: 409, description: 'API-key playlist binding requires reviewed publication' })
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  // Content-publish action — mirrors the agent POST screens/:id/publish scope.
  @RequireScopes('screens:publish')
  @ApiOperation({
    summary:
      'Assign or clear the current playlist for a screen (the single content source since Phase 7)',
  })
  @ApiResponse({ status: 200, description: 'Playlist assignment updated', type: ScreenResponseDto })
  @ApiResponse({ status: 404, description: 'Screen or playlist not found in this organization' })
  async assignPlaylist(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
    @Body() dto: AssignPlaylistDto,
  ): Promise<ApiSuccessResponse<ScreenResponseDto>> {
    const updated = await this.screens.assignPlaylist(
      orgId,
      id,
      dto.playlistId,
      this.ownershipFor(user),
    );
    return { success: true, data: ScreenResponseDto.from(updated) };
  }

  @Put(':id/kiosk-app')
  @UseGuards(PublicationReviewGuard)
  @ApiResponse({ status: 409, description: 'API-key kiosk binding requires reviewed publication' })
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({
    summary:
      'Bind or clear the interactive Kiosk App a screen runs as its overlay (interactive-kiosk layer)',
  })
  @ApiResponse({ status: 200, description: 'Kiosk app binding updated', type: ScreenResponseDto })
  @ApiResponse({ status: 404, description: 'Screen or kiosk app not found in this organization' })
  async assignKioskApp(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
    @Body() dto: AssignKioskAppDto,
  ): Promise<ApiSuccessResponse<ScreenResponseDto>> {
    this.assertKioskEnabled();
    const updated = await this.screens.setKioskApp(
      orgId,
      id,
      dto.kioskAppId,
      this.ownershipFor(user),
    );
    return { success: true, data: ScreenResponseDto.from(updated) };
  }

  @Get(':id/schedules')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'List schedules targeting this screen (direct + via any group the screen belongs to)',
  })
  async listSchedulesForScreen(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
  ): Promise<ApiSuccessResponse<ScheduleRule[]>> {
    // Per-client ownership: scope screen visibility via findOne, then
    // hand off to the schedules service (which is Phase 4c scope and
    // intentionally unchanged here).
    await this.screens.findOne(orgId, id, this.ownershipFor(user));
    const rows = await this.schedulesService.findSchedulesForScreen(orgId, id);
    return { success: true, data: rows.map(toScheduleResponse) };
  }

  @Get(':id/active-content')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Server-resolved content for this screen right now (emergency override > video wall > schedule > playlist). Used by the admin "what is playing?" widget.',
  })
  async getActiveContent(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
  ): Promise<ApiSuccessResponse<{
    payload: ScreenContentPayload | null;
    scheduleId: string | null;
    nextBoundaryAt: string | null;
  }>> {
    // Per-client ownership: 404 via findOne first so foreign screens
    // don't leak their resolved content.
    await this.screens.findOne(orgId, id, this.ownershipFor(user));
    const resolved = await this.screens.resolveActiveContentForScreen(orgId, id);
    return {
      success: true,
      data: {
        payload: resolved.payload,
        scheduleId: resolved.scheduleId,
        nextBoundaryAt: resolved.nextBoundaryAt
          ? resolved.nextBoundaryAt.toISOString()
          : null,
      },
    };
  }

  @Get(':id/now-playing')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Lightweight "Now Playing" snapshot for the dashboard — the resolved source plus best-effort playlist/composition position (pre-realtime).',
  })
  @ApiResponse({ status: 200, description: 'Now-playing snapshot returned' })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async getNowPlaying(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
  ): Promise<ApiSuccessResponse<ScreenNowPlaying>> {
    // Per-client ownership: getNowPlaying 404-gates via findOne first so
    // a foreign screen's resolved content never leaks.
    const nowPlaying = await this.screens.getNowPlaying(
      orgId,
      id,
      this.ownershipFor(user),
    );
    return { success: true, data: nowPlaying };
  }

  /**
   * Phase 4 — set or clear the full-screen emergency takeover URL. When
   * set, the URL OVERRIDES every other content source (video-wall/schedule/
   * livestream/playlist/design) at resolver priority 0 until cleared; it
   * is rendered through the existing livestream player path. Pass
   * `{ url: null }` to clear and resume normal content. The non-null URL
   * is SSRF-guarded server-side.
   */
  @Put(':id/emergency-override')
  @UseGuards(PublicationReviewGuard)
  @ApiResponse({ status: 409, description: 'API-key emergency binding requires reviewed publication' })
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({
    summary:
      'Set or clear the full-screen emergency takeover URL (overrides all other content at priority 0)',
  })
  @ApiResponse({ status: 200, description: 'Emergency override updated', type: ScreenResponseDto })
  @ApiResponse({ status: 400, description: 'URL failed the public-host SSRF guard' })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async setEmergencyOverride(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
    @Body() dto: EmergencyOverrideDto,
  ): Promise<ApiSuccessResponse<ScreenResponseDto>> {
    const updated = await this.screens.setEmergencyOverride(
      orgId,
      id,
      dto.url,
      { userId: user.id, label: user.email },
      this.ownershipFor(user),
    );
    return { success: true, data: ScreenResponseDto.from(updated) };
  }

  /**
   * Screen-capture (SA-16 / ST-11) — trigger a server-side recording of what
   * this deployed screen is showing over the requested window. A headless
   * worker renders the screen's resolved player content, records it, and lands
   * a playable file in the recordings library (reusing the existing
   * thumbnail / HLS / retention pipeline). Refuses with 403 when the org is
   * over its storage quota. Returns the pending recording row (poll
   * `/v1/preview-recordings/:id` for completion).
   */
  @Post(':id/recordings')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:write')
  @ApiOperation({
    summary:
      'Record what this deployed screen is showing for the requested duration (server-side headless capture)',
  })
  @ApiResponse({ status: 202, description: 'Recording enqueued; pending row returned' })
  @ApiResponse({ status: 403, description: 'Storage quota exhausted' })
  @ApiResponse({ status: 404, description: 'Screen not found in this organization' })
  async recordScreen(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ScreenIdPipe) id: string,
    @Body() dto: StartScreenRecordingDto,
  ): Promise<ApiSuccessResponse<PreviewRecording>> {
    const recording = await this.screens.startScreenRecording(
      orgId,
      id,
      dto.durationSeconds,
      user.id,
      this.ownershipFor(user),
    );
    return { success: true, data: recording };
  }
}
