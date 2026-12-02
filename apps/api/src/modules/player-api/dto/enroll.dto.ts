import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';
import { ScreenOrientation } from '@vewport/shared-types';
import type { PlayerEnrollRequest } from '@vewport/shared-types';

/**
 * Body of `POST /v1/player/enroll` (UNAUTHENTICATED, pairing-redesign P3.2). A
 * fresh player that opened an enrollment deep link (`?enroll=<token>`) posts the
 * plaintext token to self-bind with NO on-screen code. The server validates +
 * consumes the token, creates a screen in that org, and mints + binds a device
 * token, returning the full `{ screen, token, config }` bundle. Optional
 * name/orientation/resolution mirror the create-screen inputs; an omitted name is
 * auto-generated server-side.
 */
export class EnrollDto implements PlayerEnrollRequest {
  @ApiProperty({
    description:
      'The plaintext enrollment token from the deep link (`?enroll=<token>`). Single-use within the token budget; expired/exhausted tokens are rejected (400/410).',
    minLength: 16,
    maxLength: 256,
  })
  @IsString()
  @IsNotEmpty()
  @Length(16, 256)
  enrollmentToken!: string;

  @ApiPropertyOptional({
    description:
      'Optional screen name. When omitted the server auto-names the screen (timestamped default).',
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name?: string;

  @ApiPropertyOptional({
    description: 'Screen orientation',
    enum: ScreenOrientation,
    default: ScreenOrientation.LANDSCAPE,
  })
  @IsOptional()
  @IsEnum(ScreenOrientation)
  orientation?: ScreenOrientation;

  @ApiPropertyOptional({
    description: 'Native pixel width',
    minimum: 320,
    maximum: 7680,
    default: 1920,
    example: 1920,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(320)
  @Max(7680)
  resolutionW?: number;

  @ApiPropertyOptional({
    description: 'Native pixel height',
    minimum: 240,
    maximum: 4320,
    default: 1080,
    example: 1080,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(240)
  @Max(4320)
  resolutionH?: number;
}
