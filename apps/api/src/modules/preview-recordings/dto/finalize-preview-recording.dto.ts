import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsString, Matches, Max, Min } from 'class-validator';

export class FinalizePreviewRecordingDto {
  @ApiProperty({
    description: 'Authoritative size of the uploaded webm in bytes',
    example: 12_345_678,
    minimum: 0,
    maximum: 4 * 1024 * 1024 * 1024,
  })
  @IsInt()
  @Min(0)
  @Max(4 * 1024 * 1024 * 1024)
  sizeBytes!: number;

  @ApiProperty({
    description: 'Recording duration in milliseconds',
    example: 30_000,
    minimum: 0,
  })
  @IsInt()
  @Min(0)
  durationMs!: number;

  @ApiProperty({
    description: 'MIME type of the uploaded blob (typically video/webm)',
    example: 'video/webm',
  })
  @IsString()
  @Matches(/^video\/[a-z0-9.+-]+$/, {
    message: 'mimeType must be a video/* MIME string',
  })
  mimeType!: string;
}
