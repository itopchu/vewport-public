import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsNumber, Max, Min } from 'class-validator';

export class WeatherQueryDto {
  @ApiProperty({ description: 'Latitude in decimal degrees', example: 41.0082, minimum: -90, maximum: 90 })
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @ApiProperty({ description: 'Longitude in decimal degrees', example: 28.9784, minimum: -180, maximum: 180 })
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;

  @ApiProperty({ description: 'Measurement system', enum: ['metric', 'imperial'], example: 'metric' })
  @IsIn(['metric', 'imperial'])
  units!: 'metric' | 'imperial';
}
