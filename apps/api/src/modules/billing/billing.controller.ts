import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExcludeEndpoint,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { RawBodyRequest } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import {
  type ApiSuccessResponse,
  type BillingInvoice,
  type BillingSubscription,
  OrgRole,
  type UsageSnapshot,
  type SoftwareHostingStatus,
  type SoftwareRightsSnapshot,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { BillingService } from './billing.service';
import { BillingUsageService } from './billing-usage.service';
import { SoftwareHostingStatusService } from './software-hosting-status.service';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';
import { CreateCheckoutSessionDto } from './dto/create-checkout-session.dto';
import { CreateCustomCheckoutDto } from './dto/create-custom-checkout.dto';
import { PortalSessionDto } from './dto/portal-session.dto';
import { PurchaseAddonDto } from './dto/purchase-addon.dto';

@ApiTags('Billing')
@Controller('billing')
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly billingUsage: BillingUsageService,
    private readonly softwareHostingStatus: SoftwareHostingStatusService,
    private readonly softwareRights: SoftwareRightsService,
  ) {}

  // ---- Webhook (unauthenticated; verified via Stripe-Signature) ----

  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  // Unauthenticated by design (signature-verified) — but rate-gate forgery
  // attempts per IP. Stripe's own retries spread across IPs, so a legitimate
  // burst never approaches this.
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ApiExcludeEndpoint()
  async webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
    @Headers('x-stub-event-type') stubEventType: string | undefined,
  ): Promise<{ received: true; processed: boolean; dedup: boolean }> {
    const raw = req.rawBody;
    if (!raw || raw.length === 0) {
      throw new BadRequestException('Webhook request body is empty');
    }
    const result = await this.billing.handleWebhook(raw, signature, stubEventType);
    return { received: true, processed: result.processed, dedup: result.dedup };
  }

  // ---- Authenticated surface ----

  @Post('checkout')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description:
      'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
  })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start a Stripe checkout session for the active organization' })
  @ApiResponse({ status: 200, description: 'Checkout session URL returned' })
  @ApiResponse({ status: 403, description: 'Role not permitted' })
  async startCheckout(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateCheckoutSessionDto,
  ): Promise<ApiSuccessResponse<{ url: string; id: string; priceId: string }>> {
    const session = await this.billing.startCheckout(
      orgId,
      user.id,
      { plan: dto.plan, priceId: dto.priceId, interval: dto.interval },
      dto.successUrl,
      dto.cancelUrl,
    );
    return { success: true, data: session };
  }

  @Post('checkout/custom')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description: 'Active organization id (UUID).',
  })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start a self-serve Custom checkout (N screen-units @ €5)',
  })
  @ApiResponse({ status: 200, description: 'Checkout session URL returned' })
  @ApiResponse({ status: 400, description: 'Invalid quantities' })
  @ApiResponse({ status: 403, description: 'Role not permitted' })
  async startCustomCheckout(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateCustomCheckoutDto,
  ): Promise<ApiSuccessResponse<{ url: string; id: string; priceId: string }>> {
    const session = await this.billing.startCustomCheckout(
      orgId,
      user.id,
      dto.screens,
      dto.successUrl,
      dto.cancelUrl,
    );
    return { success: true, data: session };
  }

  @Get('subscription')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description: 'Active organization id (UUID).',
  })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Fetch the current subscription for the active organization' })
  @ApiResponse({ status: 200, description: 'Subscription returned' })
  async getSubscription(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<BillingSubscription>> {
    const subscription = await this.billing.getSubscription(orgId);
    return { success: true, data: subscription };
  }

  @Get('software-rights')
  @UseGuards(JwtAuthGuard, TenantGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false, description: 'Active organization id (UUID).' })
  @ApiOperation({ summary: 'Read startup-derived software rights separately from hosting billing' })
  @ApiResponse({ status: 200, description: 'Public installation rights; no purchase, issuer or key material' })
  async getSoftwareRights(): Promise<ApiSuccessResponse<SoftwareRightsSnapshot>> {
    return { success: true, data: this.softwareRights.getSnapshot() };
  }

  @Get('software-hosting-status')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false, description: 'Active organization id (UUID).' })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Read offline purchase-proof authenticity and separate persisted hosting metadata' })
  @ApiResponse({ status: 200, description: 'Independent software-proof and hosting status returned; no rights activated' })
  @ApiResponse({ status: 403, description: 'Workspace billing role required' })
  @ApiResponse({ status: 404, description: 'Workspace unavailable or purchase status disabled' })
  async getSoftwareHostingStatus(@Org() orgId: string): Promise<ApiSuccessResponse<SoftwareHostingStatus>> {
    return { success: true, data: await this.softwareHostingStatus.getStatus(orgId) };
  }

  @Get('usage')
  @UseGuards(JwtAuthGuard, TenantGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description: 'Active organization id (UUID).',
  })
  @ApiOperation({
    summary:
      'Read-only usage snapshot (screens / storage) for the active organization',
  })
  @ApiResponse({ status: 200, description: 'Usage snapshot returned' })
  async getUsage(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<UsageSnapshot>> {
    // Read-only + visible to every org member (no RolesGuard): the in-app
    // "approaching limit" nudge it powers is informational and never blocks an
    // action, so an editor/viewer must be able to see their own headroom — not
    // just owners/admins. Never throws on an over-limit reading; it reports.
    const usage = await this.billingUsage.getUsage(orgId);
    return { success: true, data: usage };
  }

  @Get('invoices')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description: 'Active organization id (UUID).',
  })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'List recent invoices for the active organization' })
  @ApiResponse({ status: 200, description: 'Invoices returned' })
  async listInvoices(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<{ invoices: BillingInvoice[] }>> {
    const invoices = await this.billing.getInvoices(orgId);
    return { success: true, data: { invoices } };
  }

  @Post('portal')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description: 'Active organization id (UUID).',
  })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Create a Stripe customer portal URL for the active organization' })
  @ApiResponse({ status: 200, description: 'Portal URL returned' })
  async getPortalUrl(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: PortalSessionDto,
  ): Promise<ApiSuccessResponse<{ url: string }>> {
    const result = await this.billing.getPortalUrl(orgId, user.id, dto.returnUrl);
    return { success: true, data: result };
  }

  @Post('addons/screens')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description: 'Active organization id (UUID).',
  })
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Purchase or update the screen add-on quantity' })
  @ApiResponse({ status: 200, description: 'Add-on updated' })
  async purchaseScreensAddon(
    @Org() orgId: string,
    @Body() dto: PurchaseAddonDto,
  ): Promise<ApiSuccessResponse<BillingSubscription>> {
    const subscription = await this.billing.purchaseAddon(orgId, 'screens', dto.quantity);
    return { success: true, data: subscription };
  }
}
