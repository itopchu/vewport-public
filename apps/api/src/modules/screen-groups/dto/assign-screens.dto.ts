import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsUUID,
} from 'class-validator';

export class AssignScreensDto {
  @ApiProperty({
    description: 'Screen ids to add to the group (1..100, UUID v4)',
    type: [String],
    format: 'uuid',
    minItems: 1,
    maxItems: 100,
    example: ['11111111-1111-1111-1111-111111111111'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  screenIds!: string[];
}
