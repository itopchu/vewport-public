import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { PlatformAuditAction } from '@vewport/shared-types';

/**
 * Query parameters for `GET /v1/admin/audit-log`.
 *
 * Keyset (cursor) pagination, newest-first. `cursor` is the opaque
 * base64url token returned as `nextCursor` by the previous page — pass it
 * back to walk older entries. `action` / `actorEmail` are optional
 * server-side filters applied before pagination.
 *
 * SUPER_ADMIN-gated upstream by `SystemRoleGuard`; the platform audit log
 * is platform-level (not org-scoped), so there is no `orgId` filter here.
 */
export class AuditLogQueryDto {
  @ApiPropertyOptional({
    description: 'Maximum number of entries to return on this page.',
    minimum: 1,
    maximum: 100,
    default: 50,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === undefined || value === null || value === '' ? 50 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 50;

  @ApiPropertyOptional({
    description:
      'Opaque keyset cursor from the previous response (its `nextCursor`). Omit for the first (newest) page.',
    maxLength: 512,
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @ApiPropertyOptional({
    description: 'Filter to a single platform audit action.',
    enum: PlatformAuditAction,
    enumName: 'PlatformAuditAction',
  })
  @IsOptional()
  @IsEnum(PlatformAuditAction)
  action?: PlatformAuditAction;

  @ApiPropertyOptional({
    description:
      'Case-insensitive substring match against the actor email snapshot. Wildcard characters are matched literally.',
    maxLength: 320,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(320)
  actorEmail?: string;
}
