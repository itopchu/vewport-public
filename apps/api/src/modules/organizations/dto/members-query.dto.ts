import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto';

export class MembersQueryDto extends PaginationDto {
  @ApiPropertyOptional({
    description: 'Include soft-deleted memberships in the response',
    default: false,
    type: Boolean,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === true || value === 'true' || value === '1') {
      return true;
    }
    if (value === false || value === 'false' || value === '0' || value === undefined || value === null || value === '') {
      return false;
    }
    return value;
  })
  @IsBoolean()
  includeInactive: boolean = false;
}
