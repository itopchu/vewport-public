import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

export class UpdateRetentionDaysDto {
  @ApiProperty({
    minimum: 1,
    maximum: 3650,
    example: 90,
    description: 'Days after a subscription fully ends before content is purged',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  days!: number;
}
