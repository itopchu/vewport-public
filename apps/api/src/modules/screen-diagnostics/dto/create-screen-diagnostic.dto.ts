import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ScreenDiagnosticKind } from '@vewport/shared-types';

/**
 * Request body for `POST /v1/screens/:id/diagnostics`. Sent by the player
 * runtime (authenticated by the screen token) whenever it transitions into
 * an error state or recovers from one.
 *
 * `organizationId` is intentionally absent — the server reads it from the
 * authenticated screen, never the body, so a compromised player cannot
 * fabricate cross-tenant rows.
 */
export class CreateScreenDiagnosticDto {
  @ApiProperty({
    description: 'Failure classification.',
    enum: ScreenDiagnosticKind,
    example: ScreenDiagnosticKind.ASSET_DECODE,
  })
  @IsEnum(ScreenDiagnosticKind)
  kind!: ScreenDiagnosticKind;

  @ApiProperty({
    description: 'Human-readable summary of the failure.',
    example: 'image load failed: https://cdn.example.com/banner.png',
    maxLength: 2000,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  message!: string;

  @ApiPropertyOptional({
    description: 'Captured stack trace, if available.',
    maxLength: 8000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  stack?: string;

  @ApiPropertyOptional({
    description:
      'Short fingerprint of the content payload rendering when the failure occurred.',
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  payloadHash?: string;

  @ApiPropertyOptional({
    description: "Reporting device's user-agent string.",
    maxLength: 512,
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  userAgent?: string;

  @ApiProperty({
    description: 'Client-side wall-clock timestamp of the event (ISO-8601).',
    example: '2026-05-21T18:30:00.000Z',
  })
  @IsISO8601()
  ts!: string;

  @ApiPropertyOptional({
    description:
      'true when this row records a recovery to a healthy state rather than an error.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  recovered?: boolean;
}
