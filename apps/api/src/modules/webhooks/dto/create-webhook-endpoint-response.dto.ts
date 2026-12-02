import { ApiProperty } from '@nestjs/swagger';
import type { CreateWebhookEndpointResponse } from '@vewport/shared-types';
import { WebhookEndpoint } from '../entities/webhook-endpoint.entity';
import { WebhookEndpointResponseDto } from './webhook-endpoint-response.dto';

/**
 * One-shot response returned from `POST /v1/webhook-endpoints` and from
 * the rotate-secret action. Includes the full plaintext signing
 * `secret`; these are the only two moments it is ever exposed. The
 * caller MUST persist it immediately — subsequent `GET`s only ever
 * return `secretHint`.
 */
export class CreateWebhookEndpointResponseDto
  extends WebhookEndpointResponseDto
  implements CreateWebhookEndpointResponse
{
  @ApiProperty({
    description:
      'Full plaintext signing secret (format: whsec_<48 chars>). Shown once — used to verify the X-Vewport-Signature header. Copy and store immediately.',
    example: 'whsec_Xk3f2pQvR9tZmNbH4sA6yCw1DuL0eKjVpQrStUvWxYz1',
  })
  secret!: string;

  static fromWithSecret(
    entity: WebhookEndpoint,
  ): CreateWebhookEndpointResponseDto {
    const base = WebhookEndpointResponseDto.from(entity);
    const dto = new CreateWebhookEndpointResponseDto();
    dto.id = base.id;
    dto.organizationId = base.organizationId;
    dto.url = base.url;
    dto.enabled = base.enabled;
    dto.eventTypes = base.eventTypes;
    dto.description = base.description;
    dto.secretHint = base.secretHint;
    dto.createdAt = base.createdAt;
    dto.updatedAt = base.updatedAt;
    dto.secret = entity.secret;
    return dto;
  }
}
