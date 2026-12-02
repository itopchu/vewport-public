import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { DesignData } from '@vewport/shared-types';
import { DesignVersion } from '../entities/design-version.entity';

/**
 * Response envelope for a design-version row.
 *
 * The list endpoint (`GET /:id/versions`) uses `fromSummary()` to omit the
 * heavy `canvasData` JSONB — the UI only needs `versionNumber`, `createdAt`,
 * `createdById`, and `changeNote` for the history list.
 */
export class DesignVersionResponseDto {
  @ApiProperty({ description: 'Version id (UUID)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Parent design id (UUID)', format: 'uuid' })
  designId!: string;

  @ApiProperty({ description: 'Monotonic version number within the design' })
  versionNumber!: number;

  @ApiPropertyOptional({
    description: 'DesignData snapshot. Populated only on full-fetch / restore responses.',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  canvasData!: DesignData | null;

  @ApiPropertyOptional({
    description: 'Animation payload snapshot. Null until Phase 5.',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  animationData!: Record<string, unknown> | null;

  @ApiPropertyOptional({ description: 'Optional change note', nullable: true })
  changeNote!: string | null;

  @ApiPropertyOptional({ description: 'Creator user id (UUID)', nullable: true })
  createdById!: string | null;

  @ApiProperty({ description: 'Created at (ISO 8601)' })
  createdAt!: string;

  static from(entity: DesignVersion): DesignVersionResponseDto {
    const dto = DesignVersionResponseDto.fromSummary(entity);
    dto.canvasData = entity.canvasData;
    dto.animationData = entity.animationData;
    return dto;
  }

  static fromSummary(entity: DesignVersion): DesignVersionResponseDto {
    const dto = new DesignVersionResponseDto();
    dto.id = entity.id;
    dto.designId = entity.designId;
    dto.versionNumber = entity.versionNumber;
    dto.canvasData = null;
    dto.animationData = null;
    dto.changeNote = entity.changeNote;
    dto.createdById = entity.createdById;
    dto.createdAt = entity.createdAt.toISOString();
    return dto;
  }
}
