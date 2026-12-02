import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CompositionStatus } from '@vewport/shared-types';
import type { AudioTrack, Placement } from '@vewport/shared-types';
import { Composition } from '../entities/composition.entity';

/**
 * Response envelope for a single composition.
 *
 * Two projections mirror the Design pattern:
 * - `from(entity)` — includes the full `placements` array; used by
 *   `GET /:id` and write responses so the composer can hydrate.
 * - `fromSummary(entity)` — strips `placements` (sends `[]`) to keep
 *   list payloads small. Used by `GET /`.
 */
export class CompositionResponseDto {
  @ApiProperty({ description: 'Composition id (UUID)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id (UUID)', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({ description: 'Display name' })
  name!: string;

  @ApiPropertyOptional({ description: 'Description', nullable: true })
  description!: string | null;

  @ApiProperty({ description: 'Canvas width in pixels' })
  canvasW!: number;

  @ApiProperty({ description: 'Canvas height in pixels' })
  canvasH!: number;

  @ApiPropertyOptional({ description: 'Background colour hex or null', nullable: true })
  backgroundColor!: string | null;

  @ApiProperty({
    description:
      'Placements array. Populated by GET /:id and write responses; empty in list responses.',
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  placements!: Placement[];

  @ApiPropertyOptional({
    description:
      'Background audio track (references an AUDIO media asset), or null when none.',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  audioTrack!: AudioTrack | null;

  @ApiPropertyOptional({ description: 'Thumbnail URL or null', nullable: true })
  thumbnailUrl!: string | null;

  @ApiProperty({ description: 'Status', enum: CompositionStatus })
  status!: CompositionStatus;

  @ApiProperty({ description: 'Monotonic version counter' })
  currentVersion!: number;

  @ApiProperty({ description: 'True for auto-generated (wrapper/migration) compositions' })
  isAuto!: boolean;

  @ApiPropertyOptional({ description: 'Creator user id (UUID)', nullable: true })
  createdById!: string | null;

  @ApiPropertyOptional({ description: 'Last editor user id (UUID)', nullable: true })
  lastEditedById!: string | null;

  @ApiProperty({ description: 'Created at (ISO 8601)' })
  createdAt!: string;

  @ApiProperty({ description: 'Updated at (ISO 8601)' })
  updatedAt!: string;

  /** Full projection including placements. Use for GET /:id + write responses. */
  static from(entity: Composition): CompositionResponseDto {
    const dto = CompositionResponseDto.fromSummary(entity);
    dto.placements = entity.placements ?? [];
    return dto;
  }

  /** Summary projection — strips the placements JSONB. Use for lists. */
  static fromSummary(entity: Composition): CompositionResponseDto {
    const dto = new CompositionResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.name = entity.name;
    dto.description = entity.description;
    dto.canvasW = entity.canvasW;
    dto.canvasH = entity.canvasH;
    dto.backgroundColor = entity.backgroundColor;
    dto.placements = [];
    // Small metadata — surfaced in both projections (list + detail) so the
    // editor's audio control can hydrate without an extra fetch.
    dto.audioTrack = entity.audioTrack ?? null;
    dto.thumbnailUrl = entity.thumbnailUrl;
    dto.status = entity.status;
    dto.currentVersion = entity.currentVersion;
    dto.isAuto = entity.isAuto;
    dto.createdById = entity.createdById;
    dto.lastEditedById = entity.lastEditedById;
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}
