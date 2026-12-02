import {
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import {
  generateScreenToken,
  hashToken,
} from '../../../common/tokens/screen-token.util';
import { EnrollmentToken } from '../entities/enrollment-token.entity';

/** Options for minting an enrollment token. All optional with safe defaults. */
export interface IssueEnrollmentTokenOptions {
  /**
   * Lifetime in seconds. Clamped to [MIN_EXPIRY_SECONDS, MAX_EXPIRY_SECONDS];
   * defaults to {@link EnrollmentTokenService.DEFAULT_EXPIRY_SECONDS} when omitted.
   */
  expiresInSeconds?: number;
  /** Operator-facing label, or undefined for none. */
  label?: string;
  /**
   * How many times the token may be consumed. Clamped to [1, MAX_USES];
   * defaults to 1 (single-use).
   */
  maxUses?: number;
}

/**
 * Result of minting an enrollment token. {@link token} is the PLAINTEXT value —
 * returned exactly ONCE (only the hash is persisted). The rest is the non-secret
 * summary for the management UI.
 */
export interface IssueEnrollmentTokenResult {
  token: string;
  id: string;
  expiresAt: Date;
  label: string | null;
  maxUses: number;
}

/**
 * Result of validating + consuming an enrollment token. Returns the
 * organization the token belongs to plus the row id (for audit/metadata).
 * `null` is returned for an invalid / expired / exhausted / unknown token.
 */
export interface ConsumeEnrollmentTokenResult {
  organizationId: string;
  enrollmentTokenId: string;
  createdByUserId: string;
}

/**
 * Enrollment-token service (pairing-redesign P3.1).
 *
 * Mints one-time, expiring, org-scoped enrollment tokens for no-code screen
 * provisioning. The opaque token is `generateScreenToken()` (32 random bytes,
 * base64url); only its SHA-256 hash is persisted — the plaintext is surfaced
 * ONCE at mint. `validateAndConsume` is the unauthenticated player path: it
 * verifies the hash, that the token is not expired, and that `useCount < maxUses`,
 * then atomically bumps `useCount` (+ stamps `usedAt` on the first use) so a
 * concurrent double-consume can never overshoot the budget.
 */
@Injectable()
export class EnrollmentTokenService {
  private readonly logger = new Logger(EnrollmentTokenService.name);

  /** Default token lifetime when the caller omits `expiresInSeconds` (24h). */
  static readonly DEFAULT_EXPIRY_SECONDS = 24 * 60 * 60;
  /** Floor on token lifetime (5 minutes) — a too-short link is useless. */
  static readonly MIN_EXPIRY_SECONDS = 5 * 60;
  /** Ceiling on token lifetime (30 days) — bounds the standing-credential risk. */
  static readonly MAX_EXPIRY_SECONDS = 30 * 24 * 60 * 60;
  /** Ceiling on a single token's consumption budget (a fleet-provisioning batch). */
  static readonly MAX_USES = 500;
  /** Cap on the stored label length (matches the entity column). */
  static readonly MAX_LABEL_LENGTH = 255;

  constructor(
    @InjectRepository(EnrollmentToken)
    private readonly enrollmentTokenRepo: Repository<EnrollmentToken>,
    // ConfigService is injected for future env-driven defaults; reading it lazily
    // keeps the static defaults the single source of truth for now.
    private readonly config: ConfigService<EnvConfig, true>,
  ) {
    // Touch config so the unused-parameter lint stays quiet without an `any`
    // cast; the env-driven override hook lands when product asks for it.
    void this.config;
  }

  private clampExpiry(expiresInSeconds: number | undefined): number {
    const requested =
      expiresInSeconds ?? EnrollmentTokenService.DEFAULT_EXPIRY_SECONDS;
    if (!Number.isFinite(requested)) {
      return EnrollmentTokenService.DEFAULT_EXPIRY_SECONDS;
    }
    return Math.min(
      EnrollmentTokenService.MAX_EXPIRY_SECONDS,
      Math.max(EnrollmentTokenService.MIN_EXPIRY_SECONDS, Math.floor(requested)),
    );
  }

  private clampMaxUses(maxUses: number | undefined): number {
    const requested = maxUses ?? 1;
    if (!Number.isFinite(requested)) {
      return 1;
    }
    return Math.min(
      EnrollmentTokenService.MAX_USES,
      Math.max(1, Math.floor(requested)),
    );
  }

  /**
   * Mint a one-time, expiring, org-scoped enrollment token. Returns the PLAINTEXT
   * token exactly ONCE (only the hash is stored) plus the non-secret summary.
   * The actor (`createdByUserId`) is denormalized for the management list.
   */
  async issueEnrollmentToken(
    orgId: string,
    createdByUserId: string,
    opts: IssueEnrollmentTokenOptions = {},
  ): Promise<IssueEnrollmentTokenResult> {
    const token = generateScreenToken();
    const tokenHash = hashToken(token);
    const ttl = this.clampExpiry(opts.expiresInSeconds);
    const maxUses = this.clampMaxUses(opts.maxUses);
    const expiresAt = new Date(Date.now() + ttl * 1000);
    const label =
      typeof opts.label === 'string' && opts.label.trim().length > 0
        ? opts.label.trim().slice(0, EnrollmentTokenService.MAX_LABEL_LENGTH)
        : null;

    const candidate = this.enrollmentTokenRepo.create({
      organizationId: orgId,
      createdByUserId,
      tokenHash,
      expiresAt,
      usedAt: null,
      maxUses,
      useCount: 0,
      label,
      metadata: {},
    });

    let saved: EnrollmentToken;
    try {
      saved = await this.enrollmentTokenRepo.save(candidate);
    } catch (error: unknown) {
      if (
        error instanceof QueryFailedError &&
        error.message.toLowerCase().includes('duplicate')
      ) {
        // SHA-256 collision on the token hash — astronomically unlikely; the
        // caller can simply retry to draw fresh random bytes.
        this.logger.error(
          'Duplicate enrollment token_hash collision for org ' + orgId,
        );
        throw new InternalServerErrorException(
          'Could not allocate a unique enrollment token. Please retry.',
        );
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist enrollment token for org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to create enrollment token');
    }

    this.logger.log(
      'Issued enrollment token ' +
        saved.id +
        ' for org ' +
        orgId +
        ' by user ' +
        createdByUserId +
        ' (maxUses=' +
        String(maxUses) +
        ', expiresInSeconds=' +
        String(ttl) +
        ')',
    );

    return {
      token,
      id: saved.id,
      expiresAt: saved.expiresAt,
      label: saved.label,
      maxUses: saved.maxUses,
    };
  }

  /**
   * Validate AND consume an enrollment token in one atomic step (the
   * unauthenticated player self-enroll path).
   *
   * Verifies the hash, that the token is not expired, and that
   * `use_count < max_uses`, then atomically bumps `use_count` (+ stamps
   * `used_at` on the first use) via a single conditional UPDATE … RETURNING. The
   * `use_count < max_uses` predicate lives in the WHERE clause so two concurrent
   * consumes can never both succeed past the budget — exactly one wins the row.
   *
   * Returns the org the token belongs to (+ row id + minting actor) on success,
   * or `null` for an invalid / expired / exhausted / unknown token. Never throws
   * for a benign bad token — only a true infrastructure failure raises.
   */
  async validateAndConsume(
    token: string,
  ): Promise<ConsumeEnrollmentTokenResult | null> {
    if (typeof token !== 'string' || token.length === 0) {
      return null;
    }
    const tokenHash = hashToken(token);

    try {
      const result = await this.enrollmentTokenRepo
        .createQueryBuilder()
        .update(EnrollmentToken)
        .set({
          useCount: () => '"use_count" + 1',
          // COALESCE keeps the FIRST-use stamp stable across a multi-use batch.
          usedAt: () => 'COALESCE("used_at", now())',
        })
        .where('token_hash = :tokenHash', { tokenHash })
        .andWhere('expires_at > now()')
        .andWhere('use_count < max_uses')
        .returning(['id', 'organizationId', 'createdByUserId'])
        .execute();

      const rows = (result.raw ?? []) as Array<{
        id: string;
        organization_id?: string;
        organizationId?: string;
        created_by_user_id?: string;
        createdByUserId?: string;
      }>;
      if (rows.length === 0) {
        // No row matched the predicate: unknown hash, expired, or exhausted.
        return null;
      }
      const row = rows[0];
      const organizationId = row.organization_id ?? row.organizationId;
      const createdByUserId = row.created_by_user_id ?? row.createdByUserId;
      if (
        typeof organizationId !== 'string' ||
        typeof createdByUserId !== 'string'
      ) {
        this.logger.error(
          'Enrollment token consumed but returning row was missing org/actor — id ' +
            row.id,
        );
        return null;
      }

      this.logger.log(
        'Consumed enrollment token ' +
          row.id +
          ' for org ' +
          organizationId,
      );
      return {
        organizationId,
        enrollmentTokenId: row.id,
        createdByUserId,
      };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to validate/consume enrollment token: ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to validate enrollment token',
      );
    }
  }

  /**
   * List an org's enrollment tokens (newest first). Tenant-scoped. Returns the
   * raw entities WITHOUT the hash exposed to the caller — the controller maps to
   * the secret-free {@link EnrollmentTokenSummary} (never the plaintext / hash).
   */
  async listForOrg(orgId: string): Promise<EnrollmentToken[]> {
    return this.enrollmentTokenRepo.find({
      where: { organizationId: orgId },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Revoke (hard-delete) an enrollment token. Tenant-scoped: the org id is part
   * of the delete predicate so one org can never revoke another's token. A
   * delete that matches nothing (unknown id, or already revoked) raises 404.
   */
  async revoke(orgId: string, id: string): Promise<void> {
    const result = await this.enrollmentTokenRepo.delete({
      id,
      organizationId: orgId,
    });
    if (!result.affected) {
      this.logger.warn(
        'Revoke failed: enrollment token ' + id + ' not found in org ' + orgId,
      );
      throw new NotFoundException('Enrollment token not found');
    }
    this.logger.log('Revoked enrollment token ' + id + ' in org ' + orgId);
  }
}
