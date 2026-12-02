import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateDesignDto {
  @ApiProperty({
    description: 'Design name',
    example: 'Welcome screen — lobby',
    minLength: 1,
    maxLength: 255,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;

  @ApiPropertyOptional({
    description: 'Optional description',
    maxLength: 2000,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({
    description: 'Tag array',
    type: [String],
    example: ['lobby', 'welcome'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  tags?: string[];

  @ApiProperty({
    description: 'Canvas width in pixels',
    minimum: 320,
    maximum: 7680,
    example: 1920,
  })
  @Type(() => Number)
  @IsInt()
  @Min(320)
  @Max(7680)
  width!: number;

  @ApiProperty({
    description: 'Canvas height in pixels',
    minimum: 240,
    maximum: 4320,
    example: 1080,
  })
  @Type(() => Number)
  @IsInt()
  @Min(240)
  @Max(4320)
  height!: number;
}
