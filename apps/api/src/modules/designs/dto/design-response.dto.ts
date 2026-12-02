import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DesignStatus } from '@vewport/shared-types';
import type { DesignData } from '@vewport/shared-types';
import { Design } from '../entities/design.entity';

/**
 * Response envelope for a single design.
 *
 * Two projections are supported via `from()` / `fromSummary()`:
 * - `from(entity)` — includes `canvasData` + `animationData`, used by
 *   `GET /:id` so the designer can hydrate.
 * - `fromSummary(entity)` — strips `canvasData` / `animationData` to keep
 *   list payloads small. Used by `GET /` and write endpoints.
 */
export class DesignResponseDto {
  @ApiProperty({ description: 'Design id (UUID)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id (UUID)', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({ description: 'Display name' })
  name!: string;

  @ApiPropertyOptional({ description: 'Description', nullable: true })
  description!: string | null;

  @ApiProperty({ description: 'Tag array', type: [String] })
  tags!: string[];

  @ApiProperty({ description: 'Canvas width in pixels' })
  width!: number;

  @ApiProperty({ description: 'Canvas height in pixels' })
  height!: number;

  @ApiProperty({ description: 'Status', enum: DesignStatus })
  status!: DesignStatus;

  @ApiPropertyOptional({ description: 'Thumbnail URL or null', nullable: true })
  thumbnailUrl!: string | null;

  @ApiProperty({ description: 'Monotonic version counter' })
  currentVersion!: number;

  @ApiProperty({
    description:
      'True when seeded by first-run onboarding. Badged "Sample" in the UI, excluded from plan limits/storage, removable via "Clear samples".',
  })
  isSample!: boolean;

  @ApiPropertyOptional({
    description:
      'Platform-moderation takedown stamp (ISO 8601), or null. While set the design is skipped by playback and refused by publish paths; the dashboard shows "Disabled by Vewport".',
    nullable: true,
  })
  disabledAt!: string | null;

  @ApiPropertyOptional({
    description: 'Moderation reason shown to the owning operator, or null.',
    nullable: true,
  })
  disabledReason!: string | null;

  @ApiPropertyOptional({
    description:
      'Full DesignData payload. Populated by GET /:id, omitted by list and write envelopes.',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  canvasData!: DesignData | null;

  @ApiPropertyOptional({
    description: 'Animation payload. Null until Phase 5.',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  animationData!: Record<string, unknown> | null;

  @ApiPropertyOptional({ description: 'Creator user id (UUID)', nullable: true })
  createdById!: string | null;

  @ApiPropertyOptional({
    description: 'Last editor user id (UUID)',
    nullable: true,
  })
  lastEditedById!: string | null;

  @ApiProperty({ description: 'Created at (ISO 8601)' })
  createdAt!: string;

  @ApiProperty({ description: 'Updated at (ISO 8601)' })
  updatedAt!: string;

  /** Full projection including canvasData. Use for GET /:id hydration. */
  static from(entity: Design): DesignResponseDto {
    const dto = DesignResponseDto.fromSummary(entity);
    dto.canvasData = entity.canvasData;
    dto.animationData = entity.animationData;
    return dto;
  }

  /** Summary projection — strips heavy JSONB columns. Use for lists + writes. */
  static fromSummary(entity: Design): DesignResponseDto {
    const dto = new DesignResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.name = entity.name;
    dto.description = entity.description;
    dto.tags = entity.tags ?? [];
    dto.width = entity.width;
    dto.height = entity.height;
    dto.status = entity.status;
    dto.thumbnailUrl = entity.thumbnailUrl;
    dto.currentVersion = entity.currentVersion;
    dto.isSample = entity.isSample;
    dto.disabledAt = entity.disabledAt ? entity.disabledAt.toISOString() : null;
    dto.disabledReason = entity.disabledReason;
    dto.canvasData = null;
    dto.animationData = null;
    dto.createdById = entity.createdById;
    dto.lastEditedById = entity.lastEditedById;
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}
