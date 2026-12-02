import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsInt, Max, Min } from 'class-validator';
import { TransitionType } from '@vewport/shared-types';

export class TransitionConfigDto {
  @ApiProperty({ enum: TransitionType, example: TransitionType.FADE })
  @IsEnum(TransitionType)
  type!: TransitionType;

  @ApiProperty({ minimum: 100, maximum: 2000, example: 400 })
  @IsInt()
  @Min(100)
  @Max(2000)
  durationMs!: number;
}
