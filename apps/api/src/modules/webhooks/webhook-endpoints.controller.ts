import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  OrgRole,
  type WebhookTestResponse,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateWebhookEndpointDto } from './dto/create-webhook-endpoint.dto';
import { CreateWebhookEndpointResponseDto } from './dto/create-webhook-endpoint-response.dto';
import { SendWebhookTestDto } from './dto/send-webhook-test.dto';
import { UpdateWebhookEndpointDto } from './dto/update-webhook-endpoint.dto';
import { WebhookDeliveryResponseDto } from './dto/webhook-delivery-response.dto';
import { WebhookEndpointResponseDto } from './dto/webhook-endpoint-response.dto';
import { WebhookDeliveryService } from './webhook-delivery.service';
import { WebhookEndpointsService } from './webhook-endpoints.service';

/** `GET /v1/webhook-endpoints` envelope. */
export interface ListWebhookEndpointsEnvelope {
  webhookEndpoints: WebhookEndpointResponseDto[];
}

/** `GET /v1/webhook-endpoints/:id/deliveries` envelope. */
export interface ListWebhookDeliveriesEnvelope {
  deliveries: WebhookDeliveryResponseDto[];
}

/**
 * CRUD + operational surface for an organization's outbound-webhook
 * endpoints.
 *
 * Restricted to OWNER + ADMIN: a webhook endpoint exfiltrates the org's
 * operational events to an external URL — editors and viewers do not
 * manage it. Every route is org-scoped via {@link TenantGuard}.
 *
 * Secret handling: the signing secret is returned in full ONLY by
 * `POST` (create) and `POST :id/secret` (rotate). Every other read
 * returns just a 4-char `secretHint`.
 */
@Controller('webhook-endpoints')
@ApiTags('Webhook Endpoints')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class WebhookEndpointsController {
  constructor(
    private readonly endpoints: WebhookEndpointsService,
    private readonly delivery: WebhookDeliveryService,
  ) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'List webhook endpoints for the active organization (newest first). Signing secrets are redacted.',
  })
  @ApiResponse({ status: 200, description: 'Webhook endpoints returned.' })
  @ApiResponse({ status: 403, description: 'Role not permitted — owner/admin only.' })
  async list(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<ListWebhookEndpointsEnvelope>> {
    const rows = await this.endpoints.findAll(orgId);
    return {
      success: true,
      data: {
        webhookEndpoints: rows.map((row) =>
          WebhookEndpointResponseDto.from(row),
        ),
      },
    };
  }

  @Get(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary: 'Get a single webhook endpoint. The signing secret is redacted.',
  })
  @ApiResponse({
    status: 200,
    description: 'Webhook endpoint returned.',
    type: WebhookEndpointResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Webhook endpoint not found.' })
  async findOne(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<WebhookEndpointResponseDto>> {
    const endpoint = await this.endpoints.findOne(orgId, id);
    return { success: true, data: WebhookEndpointResponseDto.from(endpoint) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'Create a webhook endpoint. The signing secret is returned once in the response and cannot be retrieved later.',
  })
  @ApiResponse({
    status: 201,
    description: 'Endpoint created — full `secret` included in the response body.',
    type: CreateWebhookEndpointResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Validation failed.' })
  @ApiResponse({
    status: 409,
    description: 'The organization has reached its webhook-endpoint limit.',
  })
  async create(
    @Org() orgId: string,
    @Body() dto: CreateWebhookEndpointDto,
  ): Promise<ApiSuccessResponse<CreateWebhookEndpointResponseDto>> {
    const endpoint = await this.endpoints.create(orgId, dto);
    return {
      success: true,
      data: CreateWebhookEndpointResponseDto.fromWithSecret(endpoint),
    };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'Update a webhook endpoint (url, subscribed events, description, enabled). The secret is redacted — use the rotate-secret action to change it.',
  })
  @ApiResponse({
    status: 200,
    description: 'Endpoint updated.',
    type: WebhookEndpointResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Validation failed.' })
  @ApiResponse({ status: 404, description: 'Webhook endpoint not found.' })
  async update(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateWebhookEndpointDto,
  ): Promise<ApiSuccessResponse<WebhookEndpointResponseDto>> {
    const endpoint = await this.endpoints.update(orgId, id, dto);
    return { success: true, data: WebhookEndpointResponseDto.from(endpoint) };
  }

  @Post(':id/secret')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'Rotate the signing secret. The new secret is returned once and replaces the old one for all future deliveries.',
  })
  @ApiResponse({
    status: 200,
    description: 'Secret rotated — new full `secret` included in the response body.',
    type: CreateWebhookEndpointResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Webhook endpoint not found.' })
  async rotateSecret(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<CreateWebhookEndpointResponseDto>> {
    const endpoint = await this.endpoints.rotateSecret(orgId, id);
    return {
      success: true,
      data: CreateWebhookEndpointResponseDto.fromWithSecret(endpoint),
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary: 'Delete a webhook endpoint (its delivery history cascades away).',
  })
  @ApiResponse({ status: 204, description: 'Endpoint deleted.' })
  @ApiResponse({ status: 404, description: 'Webhook endpoint not found.' })
  async remove(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.endpoints.remove(orgId, id);
  }

  @Get(':id/deliveries')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'Recent delivery log for an endpoint (newest first, last ~50 attempts).',
  })
  @ApiResponse({ status: 200, description: 'Delivery log returned.' })
  @ApiResponse({ status: 404, description: 'Webhook endpoint not found.' })
  async listDeliveries(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<ListWebhookDeliveriesEnvelope>> {
    // findOne enforces tenant isolation before the delivery query.
    await this.endpoints.findOne(orgId, id);
    const rows = await this.delivery.listDeliveries(id);
    return {
      success: true,
      data: {
        deliveries: rows.map((row) => WebhookDeliveryResponseDto.from(row)),
      },
    };
  }

  @Post(':id/test')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'Send a test event to this endpoint so the receiver can be verified. Defaults to the synthetic `ping` event; pass `{ eventType }` in the body to preview any other event kind with its representative sample payload.',
  })
  @ApiResponse({
    status: 202,
    description: 'Test delivery enqueued — `deliveryId` returned for log lookup.',
  })
  @ApiResponse({ status: 404, description: 'Webhook endpoint not found.' })
  async sendTest(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SendWebhookTestDto = {},
  ): Promise<ApiSuccessResponse<WebhookTestResponse>> {
    const endpoint = await this.endpoints.findOne(orgId, id);
    const deliveryId = await this.delivery.sendTest(endpoint, dto.eventType);
    return { success: true, data: { deliveryId } };
  }
}
