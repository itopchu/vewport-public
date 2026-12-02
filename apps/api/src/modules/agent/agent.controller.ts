import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import {
  type AgentMediaSummary,
  type AgentMediaPage,
  type AgentRef,
  type AgentScreenSummary,
  type ApiSuccessResponse,
  OrgRole,
  SystemRole,
} from '@vewport/shared-types';
import { CheckLimit } from '../../common/decorators/check-limit.decorator';
import { Org } from '../../common/decorators/org.decorator';
import { RequireScopes } from '../../common/decorators/require-scopes.decorator';
import { RequirePublicationReview } from '../../common/decorators/require-publication-review.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { DualAuthGuard } from '../../common/guards/dual-auth.guard';
import { LimitsGuard } from '../../common/guards/limits.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ScopesGuard } from '../../common/guards/scopes.guard';
import { PublicationReviewGuard } from '../../common/guards/publication-review.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { DesignsService } from '../designs/designs.service';
import { DesignSpecDto } from '../designs/dto/design-spec.dto';
import { MediaService } from '../media/media.service';
import { ListMediaQueryDto } from '../media/dto/list-media-query.dto';
import { ScreensService } from '../screens/screens.service';
import { ListScreensQueryDto } from '../screens/dto/list-screens-query.dto';
import { PublishToScreenDto } from '../screens/dto/publish-to-screen.dto';
import { ImportFromUrlDto } from './dto/import-from-url.dto';

/**
 * P3 — the Agent API (`/v1/agent/*`): the surface an EXTERNAL AI agent uses to
 * BUILD signage in Vewport. A clean, key-authenticated namespace so a customer's
 * Claude / GPT / Zapier / MCP client can: list screens, import a generated image
 * as media, build a design from a high-level spec, and publish content to a
 * screen — Vewport is the canvas, the agent is the brains.
 *
 * Class-level `DualAuthGuard` is deliberate (NOT method-level): NestJS STACKS
 * guards, so a method-level DualAuthGuard under a class-level JwtAuthGuard would
 * still 401 an X-API-Key request on the JWT check first (the latent bug on the
 * designs/media controllers). Hosting the agent surface here, with DualAuthGuard
 * at the class level, is what actually lets a key in — and keeps the existing
 * controllers (and their JWT-only writes) untouched.
 *
 * Writes additionally require an API-key SCOPE (`ScopesGuard` + `@RequireScopes`):
 * a key must be minted with `media:write` / `designs:write` / `screens:publish`.
 * First-party JWT/web requests bypass the scope check.
 */
@Controller('agent')
@ApiTags('Agent API')
// Agents are programmatic callers: a runaway loop can hammer the org's own
// resources far faster than a person. Class default 60/min, with tighter
// per-route caps on the expensive writes below.
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiSecurity('apiKey')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description: 'Active organization id (UUID). Required when the key creator belongs to multiple orgs.',
})
export class AgentController {
  constructor(
    private readonly screens: ScreensService,
    private readonly media: MediaService,
    private readonly designs: DesignsService,
  ) {}

  private ownershipFor(user: AuthenticatedUser): {
    userId: string;
    isSuperAdmin: boolean;
  } {
    return {
      userId: user.id,
      isSuperAdmin: user.systemRole === SystemRole.SUPER_ADMIN,
    };
  }

  @Get('screens')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List one page of screens; follow meta.totalPages using the page query.' })
  @ApiResponse({ status: 200, description: 'Screens' })
  async listScreens(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListScreensQueryDto,
  ): Promise<ApiSuccessResponse<AgentScreenSummary[]>> {
    const result = await this.screens.findAll(orgId, query, this.ownershipFor(user));
    const data: AgentScreenSummary[] = result.data.map((s) => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      status: s.status,
      currentPlaylistId: s.currentPlaylistId,
    }));
    return { success: true, data, meta: result.meta };
  }

  @Get('media')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List one page of media; pass meta.nextCursor as cursor while meta.hasMore.' })
  @ApiResponse({ status: 200, description: 'Media assets' })
  async listMedia(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListMediaQueryDto,
  ): Promise<ApiSuccessResponse<AgentMediaSummary[], AgentMediaPage['meta']>> {
    const page = await this.media.findAll(orgId, query, this.ownershipFor(user));
    const data: AgentMediaSummary[] = page.data.map((m) => ({
      id: m.id,
      name: m.originalName,
      mediaType: m.mediaType,
      width: m.width,
      height: m.height,
    }));
    return {
      success: true,
      data,
      meta: { nextCursor: page.nextCursor, hasMore: page.hasMore, pageSize: page.pageSize },
    };
  }

  @Post('media/from-url')
  @HttpCode(HttpStatus.CREATED)
  // Downloads remote bytes server-side — the costliest agent call.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(ScopesGuard, PublicationReviewGuard)
  @RequirePublicationReview('immutable-import')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('media:write')
  @ApiOperation({
    summary:
      'Legacy JWT URL import. API-key import is refused until reserved immutable drafts replace this shared-media upsert.',
  })
  @ApiResponse({ status: 201, description: 'Media imported' })
  @ApiResponse({ status: 400, description: 'URL failed the public-host SSRF guard' })
  @ApiResponse({ status: 403, description: 'Missing media:write scope or storage quota exceeded' })
  @ApiResponse({ status: 409, description: 'API-key import requires a reserved immutable draft; no media mutation performed' })
  async importMediaFromUrl(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ImportFromUrlDto,
  ): Promise<ApiSuccessResponse<AgentMediaSummary>> {
    const asset = await this.media.importFromExternalUrl(orgId, user.id, {
      url: dto.url,
      name: dto.name,
    });
    return {
      success: true,
      data: {
        id: asset.id,
        name: asset.originalName,
        mediaType: asset.mediaType,
        width: asset.width,
        height: asset.height,
      },
    };
  }

  @Post('designs')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseGuards(ScopesGuard, LimitsGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('designs:write')
  @CheckLimit('designs')
  @ApiOperation({
    summary:
      'Legacy JWT design creation. API keys must use a reserved operation at POST /agent/operations/:id/design with designs:write.',
  })
  @ApiResponse({ status: 201, description: 'Design built + created' })
  @ApiResponse({ status: 400, description: 'Invalid spec (e.g. an image block — import media + publish instead)' })
  @ApiResponse({ status: 403, description: 'Current scope or storage admission refused' })
  @ApiResponse({ status: 409, description: 'API-key caller must migrate to reserved design creation' })
  async createDesign(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DesignSpecDto,
    @Req() request: Request,
  ): Promise<ApiSuccessResponse<AgentRef>> {
    if (request.apiKeyId) throw new ConflictException({
      code: 'AGENT_OPERATION_REQUIRED',
      message: 'API-key design creation requires a reserved operation. Update the MCP helper and use POST /agent/operations/:id/design; no design was created.',
    });
    const design = await this.designs.createFromSpec(orgId, user.id, dto);
    return { success: true, data: { id: design.id, name: design.name } };
  }

  @Post('screens/:id/publish')
  @HttpCode(HttpStatus.OK)
  // Each publish fans out to live player sockets — cap accordingly.
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseGuards(ScopesGuard, PublicationReviewGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @RequireScopes('screens:publish')
  @ApiOperation({
    summary:
      'Manual JWT publication of a design OR media asset (auto-wraps + assigns). Legacy API-key publication is refused pending the reviewed operation workflow.',
  })
  @ApiResponse({ status: 200, description: 'Content published to the screen' })
  @ApiResponse({ status: 400, description: 'Provide exactly one of designId / mediaId' })
  @ApiResponse({ status: 403, description: 'Missing the screens:publish scope' })
  @ApiResponse({ status: 404, description: 'Screen / design / media not found in this organization' })
  @ApiResponse({ status: 409, description: 'API-key publication requires a reviewed operation; no content mutation performed' })
  async publish(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: PublishToScreenDto,
  ): Promise<ApiSuccessResponse<AgentScreenSummary>> {
    const screen = await this.screens.publishContentToScreen(
      orgId,
      id,
      { designId: dto.designId, mediaId: dto.mediaId },
      user.id,
      this.ownershipFor(user),
    );
    return {
      success: true,
      data: {
        id: screen.id,
        name: screen.name,
        slug: screen.slug,
        status: screen.status,
        currentPlaylistId: screen.currentPlaylistId,
      },
    };
  }
}
