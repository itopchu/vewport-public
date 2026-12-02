import { randomBytes, createHash } from 'node:crypto';
import {
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, QueryFailedError, Repository } from 'typeorm';
import { API_KEY_PREFIX, AuditAction } from '@vewport/shared-types';
import { AuditLogService } from '../audit-log/audit-log.service';
import { ApiKey } from './entities/api-key.entity';
import { CreateApiKeyDto } from './dto/create-api-key.dto';

export interface CreateApiKeyResult {
  entity: ApiKey;
  /** Full plaintext key — returned once, never persisted. */
  key: string;
}

/**
 * Acting user, threaded from the request context, used to denormalise
 * the actor onto audit-log entries.
 */
export interface ApiKeyActor {
  id: string;
  /** Display label (name or email) snapshotted onto the audit row. */
  label: string;
}

/**
 * Generates, validates, and revokes API keys for third-party integrations
 * (Odoo, WordPress, custom apps). Storage strategy:
 *
 * - A fresh 168-bit suffix is drawn from `crypto.randomBytes(21)` and
 *   encoded as base64url (28 chars). Combined with the `sc_live_` prefix
 *   the full key is 36 chars.
 * - Only the SHA-256 hex digest of the full key is stored in `key_hash`.
 * - The first 12 chars of the plaintext ("sc_live_XXXX") are stored in
 *   `prefix` so the UI can identify a key without ever re-exposing it.
 * - Revocation is soft (`revoked_at = now()`). Active-only lookups use the
 *   partial index `IDX_api_keys_active`.
 *
 * `findByKey` is the authentication hot path. It's called by `ApiKeyGuard`
 * on every request that bears an `X-API-Key` header and must stay fast:
 * one indexed lookup, then a fire-and-forget `last_used_at` update.
 */
@Injectable()
export class ApiKeysService {
  private readonly logger = new Logger(ApiKeysService.name);
  /** Chars after `sc_live_`. 21 random bytes → 28 base64url chars. */
  private static readonly SUFFIX_BYTES = 21;
  /** First 12 chars of the full key are stored as the display prefix. */
  private static readonly DISPLAY_PREFIX_LEN = 12;

  constructor(
    @InjectRepository(ApiKey)
    private readonly apiKeyRepo: Repository<ApiKey>,
    private readonly auditLog: AuditLogService,
  ) {}

  async createKey(
    orgId: string,
    actor: ApiKeyActor,
    dto: CreateApiKeyDto,
  ): Promise<CreateApiKeyResult> {
    const userId = actor.id;
    const fullKey = ApiKeysService.generateFullKey();
    const keyHash = ApiKeysService.hashKey(fullKey);
    const prefix = fullKey.slice(0, ApiKeysService.DISPLAY_PREFIX_LEN);

    const candidate = this.apiKeyRepo.create({
      organizationId: orgId,
      name: dto.name,
      keyHash,
      prefix,
      // P3 — honour the requested write/publish scopes (validated by the DTO);
      // omit/empty keeps the key read-only (the legacy default).
      scopes: dto.scopes ?? [],
      lastUsedAt: null,
      revokedAt: null,
      createdByUserId: userId,
    });

    let saved: ApiKey;
    try {
      saved = await this.apiKeyRepo.save(candidate);
    } catch (error: unknown) {
      if (
        error instanceof QueryFailedError &&
        error.message.toLowerCase().includes('duplicate')
      ) {
        // SHA-256 collision or repeated insert — astronomically unlikely
        // but retry-safe: caller should just create again.
        this.logger.error(
          'Duplicate key_hash collision for org ' + orgId + ' — aborting',
        );
        throw new InternalServerErrorException(
          'Could not allocate a unique API key. Please retry.',
        );
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist API key for org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to create API key');
    }

    this.logger.log(
      'API key ' + saved.id + ' (prefix ' + prefix + ') created for org ' +
        orgId + ' by user ' + userId,
    );

    // Best-effort audit entry — never blocks key creation.
    await this.auditLog.record({
      organizationId: orgId,
      actorUserId: actor.id,
      actorLabel: actor.label,
      action: AuditAction.API_KEY_CREATED,
      targetType: 'api_key',
      targetId: saved.id,
      targetLabel: saved.name,
      metadata: { apiKeyPrefix: saved.prefix },
    });

    return { entity: saved, key: fullKey };
  }

  async listKeys(orgId: string, includeRevoked: boolean = false): Promise<ApiKey[]> {
    const where = includeRevoked
      ? { organizationId: orgId }
      : { organizationId: orgId, revokedAt: IsNull() };
    return this.apiKeyRepo.find({
      where,
      order: { createdAt: 'DESC' },
    });
  }

  async revokeKey(orgId: string, id: string, actor: ApiKeyActor): Promise<ApiKey> {
    const result = await this.apiKeyRepo
      .createQueryBuilder()
      .update(ApiKey)
      .set({ revokedAt: () => 'now()' })
      .where('id = :id AND organization_id = :orgId AND revoked_at IS NULL', {
        id,
        orgId,
      })
      .returning('*')
      .execute();

    const rows = (result.raw ?? []) as ApiKey[];
    if (rows.length === 0) {
      this.logger.warn(
        'Revoke failed: API key ' + id + ' not found or already revoked in org ' + orgId,
      );
      throw new NotFoundException('API key not found or already revoked');
    }

    // TypeORM returning maps snake_case columns raw — normalize before returning.
    const row = rows[0];
    const normalized = await this.apiKeyRepo.findOne({ where: { id } });
    if (!normalized) {
      // Shouldn't happen: we just updated this row.
      throw new InternalServerErrorException('Failed to reload revoked key');
    }
    this.logger.log(
      'API key ' + id + ' (prefix ' + normalized.prefix + ') revoked in org ' + orgId,
    );

    // Best-effort audit entry — never blocks revocation.
    await this.auditLog.record({
      organizationId: orgId,
      actorUserId: actor.id,
      actorLabel: actor.label,
      action: AuditAction.API_KEY_REVOKED,
      targetType: 'api_key',
      targetId: normalized.id,
      targetLabel: normalized.name,
      metadata: { apiKeyPrefix: normalized.prefix },
    });

    // `row` is used only for type narrowing on the raw returning result;
    // the service contract returns the fully-mapped TypeORM entity.
    void row;
    return normalized;
  }

  /**
   * Authenticates a plaintext key. Returns the active row if the hash
   * matches and the key is not revoked; otherwise returns null.
   *
   * Updates `last_used_at` asynchronously. The update is intentionally
   * fire-and-forget (no `await`) so the auth path stays fast. A failure
   * there is logged but never bubbles up — stale `last_used_at` is
   * cosmetic, not a security concern.
   */
  async findByKey(keyString: string): Promise<ApiKey | null> {
    if (!keyString || !keyString.startsWith(API_KEY_PREFIX)) {
      return null;
    }
    const keyHash = ApiKeysService.hashKey(keyString);
    const row = await this.apiKeyRepo.findOne({
      where: { keyHash, revokedAt: IsNull() },
    });
    if (!row) {
      return null;
    }

    // Fire-and-forget last_used_at bump. Errors are swallowed but logged.
    this.markUsed(row.id).catch((error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to stamp last_used_at for API key ' + row.id + ': ' + err.message,
      );
    });

    return row;
  }

  private async markUsed(id: string): Promise<void> {
    await this.apiKeyRepo
      .createQueryBuilder()
      .update(ApiKey)
      .set({ lastUsedAt: () => 'now()' })
      .where('id = :id', { id })
      .execute();
  }

  // ---- Key material helpers (static for testability) ----

  static generateFullKey(): string {
    // 21 bytes → 28 base64url chars. base64url is URL-safe and header-safe.
    const suffix = randomBytes(ApiKeysService.SUFFIX_BYTES).toString('base64url');
    // Defensive slice in case Node ever pads — base64url of 21 bytes is
    // exactly 28 chars, but be explicit.
    return API_KEY_PREFIX + suffix.slice(0, 28);
  }

  static hashKey(fullKey: string): string {
    return createHash('sha256').update(fullKey, 'utf8').digest('hex');
  }
}
