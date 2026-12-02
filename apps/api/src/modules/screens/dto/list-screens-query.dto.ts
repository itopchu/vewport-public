import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { SCREEN_SORT_FIELDS, ScreenStatus, type ScreenSortField } from '@vewport/shared-types';
import { PaginationDto } from '../../../common/dto/pagination.dto';

export class ListScreensQueryDto extends PaginationDto<ScreenSortField> {
  @ApiPropertyOptional({
    description: 'Sort key. Defaults to createdAt.',
    enum: SCREEN_SORT_FIELDS,
    default: 'createdAt',
  })
  @IsOptional()
  @IsIn(SCREEN_SORT_FIELDS)
  declare sortBy?: ScreenSortField;

  @ApiPropertyOptional({
    description: 'Filter by screen status',
    enum: ScreenStatus,
  })
  @IsOptional()
  @IsEnum(ScreenStatus)
  status?: ScreenStatus;

  @ApiPropertyOptional({
    description: 'Filter by current screen-group UUID',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  groupId?: string;

  @ApiPropertyOptional({
    description:
      'Filter to screens with NO group assigned (ungrouped). Ignored when groupId is set.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? undefined : value === true || value === 'true' || value === '1',
  )
  @IsBoolean()
  ungrouped?: boolean;

  @ApiPropertyOptional({
    description: 'Filter by currently-assigned playlist UUID',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  playlistId?: string;

  @ApiPropertyOptional({
    description: 'Case-insensitive substring match against the screen name',
    maxLength: 120,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(120)
  search?: string;
}
