import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

export class FailPreviewRecordingDto {
  @ApiProperty({
    description: 'Short reason describing why the upload failed',
    example: 'S3 PUT returned 503',
    minLength: 1,
    maxLength: 500,
  })
  @IsString()
  @Length(1, 500)
  reason!: string;
}
