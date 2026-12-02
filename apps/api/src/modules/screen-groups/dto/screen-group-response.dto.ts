import { ApiProperty } from '@nestjs/swagger';
import type { ScreenGroup as ScreenGroupShared } from '@vewport/shared-types';
import { ScreenGroup } from '../entities/screen-group.entity';

export class ScreenGroupResponseDto implements ScreenGroupShared {
  @ApiProperty({ description: 'Group id (UUID)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id (UUID)', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({ description: 'Group name', maxLength: 120 })
  name!: string;

  @ApiProperty({
    description: 'Optional description',
    nullable: true,
    type: String,
  })
  description!: string | null;

  @ApiProperty({
    description: 'IDs of screens that belong to this group',
    type: [String],
    format: 'uuid',
  })
  screenIds!: string[];

  @ApiProperty({ description: 'Creation timestamp (ISO 8601)' })
  createdAt!: string;

  @ApiProperty({ description: 'Last update timestamp (ISO 8601)' })
  updatedAt!: string;

  static from(entity: ScreenGroup, screenIds: string[]): ScreenGroupResponseDto {
    const dto = new ScreenGroupResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.name = entity.name;
    dto.description = entity.description;
    dto.screenIds = screenIds;
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}

export class ScreenGroupListItemDto {
  @ApiProperty({ description: 'Group id (UUID)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id (UUID)', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({ description: 'Group name', maxLength: 120 })
  name!: string;

  @ApiProperty({
    description: 'Optional description',
    nullable: true,
    type: String,
  })
  description!: string | null;

  @ApiProperty({ description: 'Number of screens currently in this group', example: 4 })
  screenCount!: number;

  @ApiProperty({ description: 'Creation timestamp (ISO 8601)' })
  createdAt!: string;

  @ApiProperty({ description: 'Last update timestamp (ISO 8601)' })
  updatedAt!: string;

  static from(entity: ScreenGroup, screenCount: number): ScreenGroupListItemDto {
    const dto = new ScreenGroupListItemDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.name = entity.name;
    dto.description = entity.description;
    dto.screenCount = screenCount;
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}
