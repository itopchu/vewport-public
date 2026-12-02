import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

/**
 * Session 8.1 Track B — body for
 * `POST /v1/preview-recordings/:id/multipart-abort`.
 *
 * The endpoint deletes the row + asks S3 to release the parts uploaded
 * so far. Both calls are best-effort: a stale `uploadId` (e.g. one S3
 * already garbage-collected after its 7-day inactivity window) returns
 * a 204 from the api so the client cleanup path stays idempotent.
 */
export class AbortMultipartRecordingDto {
  @ApiProperty({
    description:
      'S3 multipart upload id originally returned from multipart-init. ' +
      'Stale ids are accepted (the abort is idempotent).',
    example:
      '2~Y3Y2Yj2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY',
    minLength: 1,
    maxLength: 1024,
  })
  @IsString()
  @Length(1, 1024)
  uploadId!: string;
}
