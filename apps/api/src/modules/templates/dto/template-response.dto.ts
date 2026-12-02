import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { DesignData } from '@vewport/shared-types';
import { TemplateCategory } from '@vewport/shared-types';
import { Template } from '../entities/template.entity';

/**
 * Public response DTO for a single template row.
 * Use `from(entity)` to map a fetched Template entity into this shape.
 */
export class TemplateResponseDto {
  @ApiProperty({ description: 'Template id (UUID)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Display name' })
  name!: string;

  @ApiPropertyOptional({ description: 'Description', nullable: true })
  description!: string | null;

  @ApiProperty({ description: 'Category', enum: TemplateCategory })
  category!: TemplateCategory;

  @ApiPropertyOptional({ description: 'Thumbnail URL or null', nullable: true })
  thumbnailUrl!: string | null;

  @ApiProperty({
    description: 'Full DesignData payload used to clone the design canvas',
    type: 'object',
    additionalProperties: true,
  })
  canvasData!: DesignData;

  @ApiProperty({ description: 'Canvas width in pixels' })
  width!: number;

  @ApiProperty({ description: 'Canvas height in pixels' })
  height!: number;

  @ApiProperty({
    description: 'True when the template is a built-in system template',
  })
  isSystem!: boolean;

  @ApiProperty({
    description:
      'Monotonic counter incremented on each `POST /v1/templates/:id/create-design`',
  })
  usageCount!: number;

  @ApiPropertyOptional({
    description:
      'Organization id that owns this template. Null for system (global) templates.',
    nullable: true,
    format: 'uuid',
  })
  organizationId!: string | null;

  @ApiPropertyOptional({
    description:
      'User who saved the template (user templates only). Null for system templates or deleted authors.',
    nullable: true,
    format: 'uuid',
  })
  createdByUserId!: string | null;

  @ApiProperty({ description: 'Created at (ISO 8601)' })
  createdAt!: string;

  @ApiProperty({ description: 'Updated at (ISO 8601)' })
  updatedAt!: string;

  static from(entity: Template): TemplateResponseDto {
    const dto = new TemplateResponseDto();
    dto.id = entity.id;
    dto.name = entity.name;
    dto.description = entity.description;
    dto.category = entity.category;
    dto.thumbnailUrl = entity.thumbnailUrl;
    dto.canvasData = entity.canvasData;
    dto.width = entity.width;
    dto.height = entity.height;
    dto.isSystem = entity.isSystem;
    dto.usageCount = entity.usageCount;
    dto.organizationId = entity.organizationId;
    dto.createdByUserId = entity.createdByUserId;
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}
