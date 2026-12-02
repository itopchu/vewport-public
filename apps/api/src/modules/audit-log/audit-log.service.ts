import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type {
  AuditAction,
  AuditLogMetadata,
  AuditTargetType,
  PaginatedResult,
} from '@vewport/shared-types';
import type { PaginationDto } from '../../common/dto/pagination.dto';
import { AuditLogEntry } from './entities/audit-log-entry.entity';

/**
 * Typed parameters for {@link AuditLogService.record}.
 *
 * Every field except `actorUserId`, `targetId`, and `metadata` is
 * required: an audit row with no actor label or target label would be
 * unreadable, which defeats the purpose of the log.
 */
export interface RecordAuditParams {
  /** Owning organization id — every row is org-scoped. */
  organizationId: string;
  /**
   * User id of the actor, or `null` for system-initiated actions with
   * no human actor.
   */
  actorUserId: string | null;
  /**
   * Denormalised actor display name/email snapshot. Captured at write
   * time so the row survives deletion of the actor's user row.
   */
  actorLabel: string;
  /** The action performed. */
  action: AuditAction;
  /** The kind of resource targeted. */
  targetType: AuditTargetType;
  /** Id of the targeted resource, or `null` when there is no target. */
  targetId: string | null;
  /**
   * Denormalised display label of the target. Captured at write time
   * so the row survives deletion of the targeted resource.
   */
  targetLabel: string;
  /** Action-specific extras, or `null` / omitted when none apply. */
  metadata?: AuditLogMetadata | null;
}

/**
 * Appends and reads people-action audit-log entries.
 *
 * Two responsibilities:
 *  1. {@link record} — called by other modules (members, api-keys) to
 *     append an entry after a sensitive action succeeds. It is
 *     **best-effort**: a persistence failure is logged but NEVER
 *     re-thrown into the caller's path. A broken audit write must not
 *     break the business operation it records — a missing log line is
 *     strictly less bad than, say, a member-removal that fails because
 *     the audit insert failed.
 *  2. {@link list} — org-scoped, paginated, newest-first read used by
 *     the owner/admin dashboard.
 */
@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(
    @InjectRepository(AuditLogEntry)
    private readonly auditRepo: Repository<AuditLogEntry>,
  ) {}

  /**
   * Appends an audit-log entry. Best-effort — see class docs.
   *
   * Returns `true` if the row was persisted, `false` if the write
   * failed (and was swallowed). Callers normally ignore the return
   * value; it exists so tests can assert the swallow behaviour.
   */
  async record(params: RecordAuditParams): Promise<boolean> {
    try {
      const entry = this.auditRepo.create({
        organizationId: params.organizationId,
        actorUserId: params.actorUserId,
        actorLabel: params.actorLabel,
        action: params.action,
        targetType: params.targetType,
        targetId: params.targetId,
        targetLabel: params.targetLabel,
        metadata: params.metadata ?? null,
      });
      const saved = await this.auditRepo.save(entry);
      this.logger.log(
        'Audit entry ' +
          saved.id +
          ' recorded: action=' +
          params.action +
          ' org=' +
          params.organizationId +
          ' actor=' +
          (params.actorUserId ?? 'system') +
          ' target=' +
          params.targetType +
          ':' +
          (params.targetId ?? 'none'),
      );
      return true;
    } catch (error: unknown) {
      // Swallow — an audit-write failure must never break the action
      // it records. Log loudly so the gap is visible in monitoring.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to record audit entry (action=' +
          params.action +
          ' org=' +
          params.organizationId +
          '): ' +
          err.message,
        err.stack,
      );
      return false;
    }
  }

  /**
   * Lists audit-log entries for an organization, newest-first,
   * paginated. Strictly tenant-isolated — the `organizationId` filter
   * is always applied so an org can never read another org's trail.
   */
  async list(
    orgId: string,
    pagination: PaginationDto,
  ): Promise<PaginatedResult<AuditLogEntry>> {
    const [items, total] = await this.auditRepo.findAndCount({
      where: { organizationId: orgId },
      order: { createdAt: 'DESC' },
      skip: pagination.skip,
      take: pagination.take,
    });
    return {
      data: items,
      meta: {
        page: pagination.page,
        pageSize: pagination.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pagination.pageSize)),
      },
    };
  }
}
