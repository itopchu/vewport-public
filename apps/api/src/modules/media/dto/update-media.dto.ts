import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  Length,
} from 'class-validator';

export class UpdateMediaDto {
  @ApiPropertyOptional({ description: 'Display file name', maxLength: 512 })
  @IsOptional()
  @IsString()
  @Length(1, 512)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  fileName?: string;

  @ApiPropertyOptional({ description: 'Tag array', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  tags?: string[];
}
