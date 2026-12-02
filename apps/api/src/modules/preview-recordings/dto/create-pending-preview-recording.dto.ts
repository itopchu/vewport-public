import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsISO8601,
  IsDefined,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  Length,
  Min,
  Max,
} from 'class-validator';
import type { CreatePendingPreviewRecordingDto as CreatePendingRecordingRequest } from '@vewport/shared-types';

export class CreatePendingPreviewRecordingDto implements CreatePendingRecordingRequest {
  @ApiProperty({
    description: 'Display name for the recording in the library',
    example: 'Live preview 2026-04-25 14:30',
    minLength: 1,
    maxLength: 200,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 200)
  name!: string;

  @ApiProperty({
    description: 'Screen IDs the designer was broadcasting to when recording started',
    type: [String],
    example: ['11111111-1111-1111-1111-111111111111'],
  })
  @IsArray()
  @ArrayMinSize(0)
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  targetScreenIds!: string[];

  @ApiProperty({
    description: 'ISO timestamp at which the local MediaRecorder started',
    example: '2026-04-25T14:30:00.000Z',
  })
  @IsISO8601()
  startedAt!: string;

  @ApiProperty({
    description: 'Exact byte length of the already-captured WebM Blob, bound into the PUT signature.',
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
    example: 123_456,
  })
  @IsDefined()
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  sizeBytes!: number;
}
