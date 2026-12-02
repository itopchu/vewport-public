import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min, ValidateNested } from 'class-validator';
import { TransitionConfigDto } from './transition.dto';

export class PlaylistDefaultsDto {
  @ApiProperty({
    minimum: 1,
    // Defaults intentionally cap lower than the per-item override
    // (which goes up to 90 days). A 24-hour playlist default is the
    // longest value that still makes sense as "the typical slide
    // length"; anything longer should be a per-item override on the
    // specific long-running slide.
    maximum: 86_400,
    example: 10,
  })
  @IsInt()
  @Min(1)
  @Max(86_400)
  itemDurationSeconds!: number;

  @ApiProperty({ type: TransitionConfigDto })
  @ValidateNested()
  @Type(() => TransitionConfigDto)
  transition!: TransitionConfigDto;
}
