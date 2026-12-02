import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  type ApiSuccessResponse,
  OrgPlan,
  OrgRole,
  type SamlConnectionResponse,
  type SamlServiceProviderInfo,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { AuthService } from './auth.service';
import { extractRequestContext } from './request-context';
import { SamlService } from './saml.service';
import { SamlConnectionDto } from './dto/saml-connection.dto';
import { SamlConnectionResponseDto } from './dto/saml-connection-response.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import type { AuthenticatedUser } from './types/authenticated-user';
import { OrganizationsService } from '../organizations/organizations.service';

/**
 * SAML 2.0 SSO controller.
 *
 * Two distinct surfaces share the `auth/saml` prefix:
 *
 *  1. **The public SP-initiated login flow** — unauthenticated, keyed by
 *     org slug:
 *       - `GET  :orgSlug/login`    — passport redirects the browser to
 *         the org's IdP.
 *       - `POST :orgSlug/acs`      — the IdP POSTs the signed assertion
 *         here (the Assertion Consumer Service); on success the browser
 *         is redirected to the web app with a session in the URL
 *         fragment, exactly like the OAuth callbacks.
 *       - `GET  :orgSlug/metadata` — SP metadata XML the org's IdP admin
 *         imports.
 *
 *  2. **The org-scoped admin API** — `auth/saml/connection`, guarded by
 *     `JwtAuthGuard + TenantGuard + RolesGuard` (OWNER / ADMIN), for
 *     managing the calling organization's SAML connection:
 *       - `GET    connection` — the current connection (+ SP coordinates).
 *       - `PUT    connection` — create or update the connection.
 *       - `DELETE connection` — remove the connection.
 *
 * The ACS endpoint receives a form-encoded `SAMLResponse`; the api's
 * global body parser already enables `urlencoded` (see `main.ts`
 * `app.useBodyParser('urlencoded', …)`), so no extra wiring is needed.
 */
@Controller('auth/saml')
@ApiTags('SAML SSO')
export class SamlController {
  constructor(
    private readonly samlService: SamlService,
    private readonly authService: AuthService,
    private readonly organizationsService: OrganizationsService,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  // ------------------------------------------------------------------
  // Public SP-initiated login flow
  // ------------------------------------------------------------------

  @Get(':orgSlug/login')
  @UseGuards(AuthGuard('saml'))
  @ApiOperation({
    summary:
      "Initiate SP-initiated SAML login for an organization. Passport redirects the browser to the organization's identity provider. Returns 401 when the org has no enabled SAML connection.",
  })
  @ApiResponse({ status: 302, description: 'Redirect to the IdP SSO URL' })
  @ApiResponse({ status: 401, description: 'SAML not configured for this org' })
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  samlLogin(): void {
    // The AuthGuard performs the redirect; this method body never runs.
  }

  @Post(':orgSlug/acs')
  @UseGuards(AuthGuard('saml'))
  @ApiOperation({
    summary:
      'SAML Assertion Consumer Service. The identity provider POSTs the signed assertion here; on success the browser is redirected to the web app with a session in the URL fragment.',
  })
  @ApiResponse({
    status: 302,
    description: 'Redirect to the web app with the session in the URL fragment',
  })
  async samlAcs(@Req() req: Request, @Res() res: Response): Promise<void> {
    const user = req.user as AuthenticatedUser | undefined;
    if (!user || !user.id) {
      return res.redirect(this.buildSamlErrorUrl('SAML sign-in failed'));
    }
    try {
      const session = await this.authService.issueSessionForUserId(
        user.id,
        extractRequestContext(req),
      );
      return res.redirect(this.buildSamlRedirectUrl(session));
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Unknown error';
      return res.redirect(this.buildSamlErrorUrl(message));
    }
  }

  @Get(':orgSlug/metadata')
  @Header('Content-Type', 'text/xml')
  @ApiOperation({
    summary:
      "Service-provider metadata XML for an organization. The customer's IdP admin imports this to register Vewport as a relying party. The descriptor is a pure function of the API URL and the org slug — it is available before a connection row exists so the IdP can be set up first.",
  })
  @ApiResponse({ status: 200, description: 'SP metadata XML' })
  samlMetadata(@Param('orgSlug') orgSlug: string): string {
    return this.buildServiceProviderMetadata(orgSlug);
  }

  // ------------------------------------------------------------------
  // Org-scoped admin API — manage the calling org's SAML connection
  // ------------------------------------------------------------------

  @Get('connection')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description:
      'Active organization id (UUID). Required when the user belongs to multiple organizations.',
  })
  @ApiOperation({
    summary:
      "Get the calling organization's SAML connection plus the service-provider coordinates the IdP admin needs.",
  })
  @ApiResponse({ status: 200, description: 'Connection (or null) returned' })
  @ApiResponse({ status: 403, description: 'Role not permitted — owner/admin only' })
  async getConnection(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<SamlConnectionResponse>> {
    const connection = await this.samlService.getConnectionForOrg(orgId);
    const organization = await this.organizationsService.findById(orgId);
    const data: SamlConnectionResponse = {
      connection: connection
        ? SamlConnectionResponseDto.from(connection)
        : null,
      serviceProvider: this.buildServiceProviderInfo(organization.slug),
      planEligible: this.isPlanEligible(organization.plan),
    };
    return { success: true, data };
  }

  @Put('connection')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description:
      'Active organization id (UUID). Required when the user belongs to multiple organizations.',
  })
  @ApiOperation({
    summary:
      "Create or update the calling organization's SAML connection. Enabling the connection requires a Business or Enterprise plan.",
  })
  @ApiResponse({ status: 200, description: 'Connection saved' })
  @ApiResponse({ status: 400, description: 'Validation failed' })
  @ApiResponse({
    status: 403,
    description:
      'Role not permitted, or enabling SAML on a plan below Business/Enterprise',
  })
  async upsertConnection(
    @Org() orgId: string,
    @Body() dto: SamlConnectionDto,
  ): Promise<ApiSuccessResponse<SamlConnectionResponse>> {
    const connection = await this.samlService.upsertConnection(orgId, dto);
    const organization = await this.organizationsService.findById(orgId);
    const data: SamlConnectionResponse = {
      connection: SamlConnectionResponseDto.from(connection),
      serviceProvider: this.buildServiceProviderInfo(organization.slug),
      planEligible: this.isPlanEligible(organization.plan),
    };
    return { success: true, data };
  }

  @Delete('connection')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description:
      'Active organization id (UUID). Required when the user belongs to multiple organizations.',
  })
  @ApiOperation({
    summary: "Delete the calling organization's SAML connection (idempotent).",
  })
  @ApiResponse({ status: 204, description: 'Connection deleted' })
  @ApiResponse({ status: 403, description: 'Role not permitted — owner/admin only' })
  async deleteConnection(@Org() orgId: string): Promise<void> {
    await this.samlService.deleteConnection(orgId);
  }

  // ------------------------------------------------------------------
  // URL + metadata helpers
  // ------------------------------------------------------------------

  /** API base URL without a trailing slash. */
  private apiUrl(): string {
    return this.configService
      .get('API_URL', { infer: true })
      .replace(/\/$/, '');
  }

  /** Web app base URL without a trailing slash. */
  private appUrl(): string {
    return this.configService
      .get('APP_URL', { infer: true })
      .replace(/\/$/, '');
  }

  /**
   * Post-ACS web redirect. Tokens go in the URL fragment (after `#`) so
   * they never reach access logs or get forwarded as a referrer —
   * byte-identical to `auth.controller.ts`'s `buildOAuthRedirectUrl`,
   * with `provider=saml`.
   */
  private buildSamlRedirectUrl(session: {
    accessToken: string;
    refreshToken: string;
    accessTokenExpiresAt: string;
    refreshTokenExpiresAt: string;
  }): string {
    const fragment = new URLSearchParams({
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      accessTokenExpiresAt: session.accessTokenExpiresAt,
      refreshTokenExpiresAt: session.refreshTokenExpiresAt,
      provider: 'saml',
    }).toString();
    return this.appUrl() + '/oauth-callback#' + fragment;
  }

  /** Failed-login web redirect — mirrors `buildOAuthErrorUrl`. */
  private buildSamlErrorUrl(message: string): string {
    const params = new URLSearchParams({
      provider: 'saml',
      error: message,
    }).toString();
    return this.appUrl() + '/login?' + params;
  }

  /** The SP-side coordinates the customer's IdP admin needs. */
  private buildServiceProviderInfo(orgSlug: string): SamlServiceProviderInfo {
    const base =
      this.apiUrl() + '/v1/auth/saml/' + encodeURIComponent(orgSlug);
    return {
      entityId: base + '/metadata',
      acsUrl: base + '/acs',
      metadataUrl: base + '/metadata',
      orgSlug,
    };
  }

  /**
   * Whether the org may enable a SAML connection. SSO is available on every
   * plan now (no feature gates), so this is always true — kept so the
   * response keeps its `planEligible` field for the web settings card.
   */
  private isPlanEligible(_plan: OrgPlan): boolean {
    return true;
  }

  /**
   * Builds minimal, valid SP metadata XML for an org slug.
   *
   * The descriptor advertises a single HTTP-POST Assertion Consumer
   * Service at the org's ACS URL and uses the metadata URL itself as
   * the SP `entityID` — the same value the strategy passes as the SAML
   * `issuer`, so the IdP-side and SP-side entity IDs always agree.
   *
   * Deliberately DB-free: the descriptor depends only on the API URL +
   * the slug, so it is available before a connection row exists — the
   * customer's IdP admin imports it to set the IdP up first, then
   * configures the connection in Vewport.
   */
  private buildServiceProviderMetadata(orgSlug: string): string {
    const base =
      this.apiUrl() + '/v1/auth/saml/' + encodeURIComponent(orgSlug);
    const entityId = base + '/metadata';
    const acsUrl = base + '/acs';
    return (
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" ' +
      'entityID="' +
      xmlEscape(entityId) +
      '">\n' +
      '  <md:SPSSODescriptor AuthnRequestsSigned="false" ' +
      'WantAssertionsSigned="true" ' +
      'protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">\n' +
      '    <md:NameIDFormat>' +
      'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress' +
      '</md:NameIDFormat>\n' +
      '    <md:AssertionConsumerService ' +
      'Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" ' +
      'Location="' +
      xmlEscape(acsUrl) +
      '" index="0" isDefault="true"/>\n' +
      '  </md:SPSSODescriptor>\n' +
      '</md:EntityDescriptor>\n'
    );
  }
}

/** Escapes the five XML predefined entities for safe attribute/text use. */
function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
