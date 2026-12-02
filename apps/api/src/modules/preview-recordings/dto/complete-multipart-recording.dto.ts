import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * Single completed part.  S3 part numbers are 1-based and capped at
 * 10,000 per upload.  ETag is whatever S3 returned in the `ETag`
 * response header from the part's PUT — we do NOT strip the surrounding
 * quotes here; `CompleteMultipartUpload` accepts them either way and
 * leaving them in keeps the round-trip lossless.
 */
export class MultipartRecordingPartDto {
  @ApiProperty({
    description: 'S3 part number (1-based, monotonic, ≤ 10,000)',
    example: 1,
    minimum: 1,
    maximum: 10_000,
  })
  @IsInt()
  @Min(1)
  @Max(10_000)
  partNumber!: number;

  @ApiProperty({
    description:
      'ETag returned by the S3 PUT for this part. Quotes around the value' +
      ' are accepted and forwarded verbatim to CompleteMultipartUpload.',
    example: '"d41d8cd98f00b204e9800998ecf8427e"',
    minLength: 1,
    maxLength: 256,
  })
  @IsString()
  @Length(1, 256)
  etag!: string;
}

/**
 * Body for `POST /v1/preview-recordings/:id/multipart-complete`.
 */
export class CompleteMultipartRecordingDto {
  @ApiProperty({
    description: 'S3 multipart upload id returned from multipart-init',
    example:
      '2~Y3Y2Yj2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY2YjY',
    minLength: 1,
    maxLength: 1024,
  })
  @IsString()
  @Length(1, 1024)
  uploadId!: string;

  @ApiProperty({
    description: 'Ordered list of completed parts (one entry per uploaded chunk)',
    type: [MultipartRecordingPartDto],
    minItems: 1,
    maxItems: 10_000,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10_000)
  @ValidateNested({ each: true })
  @Type(() => MultipartRecordingPartDto)
  parts!: MultipartRecordingPartDto[];
}
