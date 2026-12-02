import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type {
  PlatformAuditAction,
  PlatformAuditLogPage,
  PlatformAuditMetadata,
  PlatformAuditTargetType,
} from '@vewport/shared-types';
import { PlatformAuditLogEntry } from './entities/platform-audit-log.entity';
import { escapeLikeTerm } from '../../common/util/like-escape';

/**
 * Typed parameters for {@link PlatformAuditService.record}.
 *
 * Every field except `actorUserId`, `targetId`, `metadata`, and `ip` is
 * required: an audit row with no actor email would be unreadable, which
 * defeats the purpose of the log.
 */
export interface RecordPlatformAuditParams {
  /**
   * User id of the SUPER_ADMIN actor, or `null` for system-initiated
   * actions with no human actor.
   */
  actorUserId: string | null;
  /**
   * Denormalised actor email snapshot. Captured at write time so the row
   * survives deletion of the actor's user row.
   */
  actorEmail: string;
  /** The privileged action performed. */
  action: PlatformAuditAction;
  /** The kind of resource targeted ('user' | 'platform'). */
  targetType: PlatformAuditTargetType;
  /** Id of the targeted resource, or `null` when there is no target. */
  targetId: string | null;
  /**
   * Action-specific extras (incl. before/after snapshots), or `null` /
   * omitted when none apply.
   */
  metadata?: PlatformAuditMetadata | null;
  /** Source IP the action was performed from, or `null` if unresolved. */
  ip?: string | null;
}

/**
 * Typed parameters for {@link PlatformAuditService.list}. Every field is
 * optional; the service applies sensible defaults (newest-first, page of
 * 50) when omitted.
 */
export interface ListPlatformAuditParams {
  /**
   * Page size (1–100). The service clamps out-of-range values; the DTO
   * normally enforces this at the edge, but the clamp keeps the service
   * safe for direct/internal callers.
   */
  limit?: number;
  /**
   * Opaque keyset cursor from a previous page's `nextCursor`. Decodes to
   * the `{ createdAt, id }` of the last row already seen; a malformed
   * token is a client error (400).
   */
  cursor?: string;
  /** Restrict to a single {@link PlatformAuditAction}. */
  action?: PlatformAuditAction;
  /**
   * Case-insensitive substring match against the denormalised
   * `actorEmail` snapshot.
   */
  actorEmail?: string;
}

/** Default page size when the caller does not specify a `limit`. */
const DEFAULT_AUDIT_PAGE_SIZE = 50;
/** Hard ceiling on a single page, mirrored by the query DTO. */
const MAX_AUDIT_PAGE_SIZE = 100;

/** Decoded shape of the opaque keyset-pagination cursor. */
interface AuditKeysetCursor {
  createdAt: string;
  id: string;
}

/** Encode a keyset cursor to an opaque, URL-safe base64 token. */
function encodeAuditCursor(cursor: AuditKeysetCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

/**
 * Decode an opaque cursor token. A malformed token is a client error,
 * surfaced as a 400 (matching {@link AdminContentService}'s cursor
 * handling).
 */
function decodeAuditCursor(raw: string): AuditKeysetCursor {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as Partial<AuditKeysetCursor>;
    if (
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.id !== 'string'
    ) {
      throw new Error('malformed cursor payload');
    }
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw new BadRequestException('Invalid pagination cursor');
  }
}

/**
 * Map a persisted {@link PlatformAuditLogEntry} ORM row onto the wire
 * shape the web client consumes (createdAt serialised as ISO-8601).
 */
function toWireEntry(
  row: PlatformAuditLogEntry,
): PlatformAuditLogPage['data'][number] {
  return {
    id: row.id,
    actorUserId: row.actorUserId,
    actorEmail: row.actorEmail,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata: row.metadata,
    ip: row.ip,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Appends platform-level (SUPER_ADMIN) audit-log entries.
 *
 * {@link record} is called by the admin controller after a privileged
 * action succeeds. Like the org-scoped {@link AuditLogService}, it is
 * **best-effort**: a persistence failure is logged but NEVER re-thrown
 * into the caller's path. A broken audit write must not break the
 * privileged operation it records — a missing log line is strictly less
 * bad than, say, a super-admin grant that fails because the audit insert
 * failed.
 *
 * Reads of this table are intentionally NOT exposed in this pass (no
 * admin-console UI yet — see the follow-up note in the task summary); the
 * rows are durable and queryable directly until that surface lands.
 */
@Injectable()
export class PlatformAuditService {
  private readonly logger = new Logger(PlatformAuditService.name);

  constructor(
    @InjectRepository(PlatformAuditLogEntry)
    private readonly auditRepo: Repository<PlatformAuditLogEntry>,
  ) {}

  /**
   * Appends a platform-audit-log entry. Best-effort — see class docs.
   *
   * Returns `true` if the row was persisted, `false` if the write failed
   * (and was swallowed). Callers normally ignore the return value; it
   * exists so tests can assert the swallow behaviour.
   */
  async record(params: RecordPlatformAuditParams): Promise<boolean> {
    try {
      const entry = this.auditRepo.create({
        actorUserId: params.actorUserId,
        actorEmail: params.actorEmail,
        action: params.action,
        targetType: params.targetType,
        targetId: params.targetId,
        metadata: params.metadata ?? null,
        ip: params.ip ?? null,
      });
      const saved = await this.auditRepo.save(entry);
      this.logger.log(
        'Platform audit entry ' +
          saved.id +
          ' recorded: action=' +
          params.action +
          ' actor=' +
          (params.actorUserId ?? 'system') +
          ' (' +
          params.actorEmail +
          ') target=' +
          params.targetType +
          ':' +
          (params.targetId ?? 'none'),
      );
      return true;
    } catch (error: unknown) {
      // Swallow — an audit-write failure must never break the privileged
      // action it records. Log loudly so the gap is visible in monitoring.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to record platform audit entry (action=' +
          params.action +
          ' actor=' +
          (params.actorUserId ?? 'system') +
          '): ' +
          err.message,
        err.stack,
      );
      return false;
    }
  }

  /**
   * Read a keyset-paginated, newest-first page of platform-audit entries
   * for the owner admin console.
   *
   * Ordering is `created_at DESC, id DESC` so the (created_at, id) pair is
   * a stable tiebreaker even for rows written in the same millisecond.
   * `limit + 1` rows are fetched to detect whether a further (older) page
   * exists; the extra row is trimmed and its predecessor encoded into
   * `nextCursor`.
   *
   * This table is platform-level (NOT org-scoped) — read access is gated
   * upstream by `SystemRoleGuard` (SUPER_ADMIN only); see the entity
   * docs for why there is no `organizationId` to filter on.
   */
  async list(params: ListPlatformAuditParams): Promise<PlatformAuditLogPage> {
    const limit = Math.min(
      MAX_AUDIT_PAGE_SIZE,
      Math.max(1, Math.trunc(params.limit ?? DEFAULT_AUDIT_PAGE_SIZE)),
    );

    const qb = this.auditRepo
      .createQueryBuilder('a')
      .orderBy('a.createdAt', 'DESC')
      .addOrderBy('a.id', 'DESC')
      .take(limit + 1);

    if (params.action !== undefined) {
      qb.andWhere('a.action = :action', { action: params.action });
    }

    if (params.actorEmail !== undefined) {
      const term = params.actorEmail.trim();
      if (term.length > 0) {
        qb.andWhere(
          "LOWER(a.actorEmail) LIKE :actorEmail ESCAPE '\\'",
          { actorEmail: '%' + escapeLikeTerm(term.toLowerCase()) + '%' },
        );
      }
    }

    if (params.cursor !== undefined && params.cursor.length > 0) {
      const cursor = decodeAuditCursor(params.cursor);
      qb.andWhere(
        '(a.createdAt < :cCreatedAt OR (a.createdAt = :cCreatedAt AND a.id < :cId))',
        { cCreatedAt: cursor.createdAt, cId: cursor.id },
      );
    }

    let rows: PlatformAuditLogEntry[];
    try {
      rows = await qb.getMany();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to list platform audit entries: ' + err.message,
        err.stack,
      );
      throw new BadRequestException('Failed to read the platform audit log');
    }

    if (rows.length > limit) {
      const trimmed = rows.slice(0, limit);
      const last = trimmed[trimmed.length - 1]!;
      const nextCursor = encodeAuditCursor({
        createdAt: last.createdAt.toISOString(),
        id: last.id,
      });
      return { data: trimmed.map(toWireEntry), nextCursor };
    }
    return { data: rows.map(toWireEntry), nextCursor: null };
  }
}
