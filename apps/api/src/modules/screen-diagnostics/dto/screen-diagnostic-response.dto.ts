import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ScreenDiagnosticKind } from '@vewport/shared-types';
import type { ScreenDiagnostic as ScreenDiagnosticDtoShape } from '@vewport/shared-types';
import { ScreenDiagnostic } from '../entities/screen-diagnostic.entity';

/**
 * Response shape for `GET /v1/screens/:id/diagnostics`. The dashboard's
 * "Recent issues" panel renders these. Mirrors the `ScreenDiagnostic`
 * interface in `@vewport/shared-types` — `from()` maps the entity.
 */
export class ScreenDiagnosticResponseDto implements ScreenDiagnosticDtoShape {
  @ApiProperty({ description: 'Diagnostic row id (UUID)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Screen this diagnostic belongs to', format: 'uuid' })
  screenId!: string;

  @ApiProperty({ description: 'Failure classification', enum: ScreenDiagnosticKind })
  kind!: ScreenDiagnosticKind;

  @ApiProperty({ description: 'Human-readable failure summary' })
  message!: string;

  @ApiPropertyOptional({ description: 'Captured stack trace, or null', nullable: true })
  stack!: string | null;

  @ApiPropertyOptional({
    description: 'Content-payload fingerprint, or null',
    nullable: true,
  })
  payloadHash!: string | null;

  @ApiPropertyOptional({
    description: "Reporting device's user-agent, or null",
    nullable: true,
  })
  userAgent!: string | null;

  @ApiProperty({
    description: 'true if this row is a recovery event rather than an error',
  })
  recovered!: boolean;

  @ApiProperty({ description: 'Server insert timestamp (ISO-8601)' })
  createdAt!: string;

  /** Map a persisted entity to its API response shape. */
  static from(row: ScreenDiagnostic): ScreenDiagnosticResponseDto {
    const dto = new ScreenDiagnosticResponseDto();
    dto.id = row.id;
    dto.screenId = row.screenId;
    dto.kind = row.kind;
    dto.message = row.message;
    dto.stack = row.stack;
    dto.payloadHash = row.payloadHash;
    dto.userAgent = row.userAgent;
    dto.recovered = row.recovered;
    dto.createdAt = row.createdAt.toISOString();
    return dto;
  }
}
