import { randomBytes } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  WEBHOOK_ENDPOINT_MAX_PER_ORG,
  WEBHOOK_SECRET_PREFIX,
} from '@vewport/shared-types';
import { WebhookEndpoint } from './entities/webhook-endpoint.entity';
import type { CreateWebhookEndpointDto } from './dto/create-webhook-endpoint.dto';
import type { UpdateWebhookEndpointDto } from './dto/update-webhook-endpoint.dto';

/**
 * CRUD for an organization's outbound-webhook endpoints.
 *
 * Strictly tenant-isolated — every query is filtered by `organizationId`
 * so an org can never read, mutate, or delete another org's endpoints.
 *
 * Secret handling. Each endpoint carries a per-endpoint HMAC signing
 * secret generated server-side from `crypto.randomBytes`. The full
 * plaintext secret is returned exactly twice in an endpoint's lifetime:
 *  1. on `create` — in {@link CreateWebhookEndpointResponseDto};
 *  2. on `rotateSecret` — when the user explicitly rotates it.
 * Every other read returns only a 4-char `secretHint`. The secret is
 * stored in plaintext (not hashed) because the delivery worker must
 * read it back to sign each outgoing request — but it is never
 * projected onto a list/get response DTO.
 */
@Injectable()
export class WebhookEndpointsService {
  private readonly logger = new Logger(WebhookEndpointsService.name);

  /** Random bytes behind the `whsec_` prefix. 36 bytes → 48 base64url chars. */
  private static readonly SECRET_BYTES = 36;

  constructor(
    @InjectRepository(WebhookEndpoint)
    private readonly endpointRepo: Repository<WebhookEndpoint>,
  ) {}

  /** Lists every endpoint for an organization, newest-first. */
  async findAll(orgId: string): Promise<WebhookEndpoint[]> {
    return this.endpointRepo.find({
      where: { organizationId: orgId },
      order: { createdAt: 'DESC' },
    });
  }

  /** Loads a single endpoint, scoped to the organization. */
  async findOne(orgId: string, id: string): Promise<WebhookEndpoint> {
    const endpoint = await this.endpointRepo.findOne({
      where: { id, organizationId: orgId },
    });
    if (!endpoint) {
      this.logger.warn(
        'Webhook endpoint ' + id + ' not found in org ' + orgId,
      );
      throw new NotFoundException('Webhook endpoint ' + id + ' not found');
    }
    return endpoint;
  }

  /**
   * Creates a new endpoint for the organization. A signing secret is
   * generated here and persisted; the caller surfaces it once via
   * {@link CreateWebhookEndpointResponseDto}.
   */
  async create(
    orgId: string,
    dto: CreateWebhookEndpointDto,
  ): Promise<WebhookEndpoint> {
    const existingCount = await this.endpointRepo.count({
      where: { organizationId: orgId },
    });
    if (existingCount >= WEBHOOK_ENDPOINT_MAX_PER_ORG) {
      this.logger.warn(
        'Webhook endpoint create rejected for org ' +
          orgId +
          ': at the ' +
          String(WEBHOOK_ENDPOINT_MAX_PER_ORG) +
          '-endpoint limit',
      );
      throw new ConflictException(
        'This organization has reached the maximum of ' +
          String(WEBHOOK_ENDPOINT_MAX_PER_ORG) +
          ' webhook endpoints',
      );
    }

    this.logger.log(
      'Creating webhook endpoint for ' +
        dto.url +
        ' (events=' +
        dto.eventTypes.join(',') +
        ') in org ' +
        orgId,
    );
    try {
      const entity = this.endpointRepo.create({
        organizationId: orgId,
        url: dto.url,
        secret: WebhookEndpointsService.generateSecret(),
        enabled: dto.enabled ?? true,
        eventTypes: [...dto.eventTypes],
        description: dto.description ?? null,
      });
      const saved = await this.endpointRepo.save(entity);
      this.logger.log(
        'Webhook endpoint ' + saved.id + ' created in org ' + orgId,
      );
      return saved;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to create webhook endpoint for org ' +
          orgId +
          ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to create webhook endpoint',
      );
    }
  }

  /**
   * Updates an endpoint. Omitted fields are left unchanged; an explicit
   * `null` for `description` clears it. The secret is never touched
   * here — rotation is the dedicated {@link rotateSecret} action.
   */
  async update(
    orgId: string,
    id: string,
    dto: UpdateWebhookEndpointDto,
  ): Promise<WebhookEndpoint> {
    const existing = await this.findOne(orgId, id);

    if (dto.url !== undefined) {
      existing.url = dto.url;
    }
    if (dto.eventTypes !== undefined) {
      existing.eventTypes = [...dto.eventTypes];
    }
    if (dto.description !== undefined) {
      existing.description = dto.description;
    }
    if (dto.enabled !== undefined) {
      existing.enabled = dto.enabled;
    }

    this.logger.log('Updating webhook endpoint ' + id + ' in org ' + orgId);
    try {
      const saved = await this.endpointRepo.save(existing);
      this.logger.log('Webhook endpoint ' + saved.id + ' updated');
      return saved;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to update webhook endpoint ' + id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to update webhook endpoint',
      );
    }
  }

  /**
   * Rotates an endpoint's signing secret. The new plaintext secret is
   * returned (via the saved entity) so the caller can surface it once.
   * In-flight deliveries already signed with the old secret are not
   * affected — they were signed before rotation.
   */
  async rotateSecret(orgId: string, id: string): Promise<WebhookEndpoint> {
    const existing = await this.findOne(orgId, id);
    existing.secret = WebhookEndpointsService.generateSecret();
    this.logger.log(
      'Rotating signing secret for webhook endpoint ' + id + ' in org ' + orgId,
    );
    try {
      const saved = await this.endpointRepo.save(existing);
      this.logger.log('Webhook endpoint ' + saved.id + ' secret rotated');
      return saved;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to rotate secret for webhook endpoint ' +
          id +
          ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to rotate webhook endpoint secret',
      );
    }
  }

  /**
   * Deletes an endpoint. Its `webhook_deliveries` rows cascade away via
   * the FK `ON DELETE CASCADE`.
   */
  async remove(orgId: string, id: string): Promise<void> {
    const existing = await this.findOne(orgId, id);
    this.logger.log('Deleting webhook endpoint ' + id + ' in org ' + orgId);
    try {
      await this.endpointRepo.remove(existing);
      this.logger.log('Webhook endpoint ' + id + ' deleted');
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to delete webhook endpoint ' + id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to delete webhook endpoint',
      );
    }
  }

  // ---- Secret material helper (static for testability) ----

  /**
   * Generates a fresh signing secret: the `whsec_` prefix followed by 48
   * URL-safe base64 chars drawn from 36 random bytes (288 bits of
   * entropy). base64url is header-safe so the secret can be copied into
   * config files and env vars without escaping.
   */
  static generateSecret(): string {
    const suffix = randomBytes(WebhookEndpointsService.SECRET_BYTES).toString(
      'base64url',
    );
    return WEBHOOK_SECRET_PREFIX + suffix.slice(0, 48);
  }
}
