import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateIf,
} from 'class-validator';

/**
 * Body for `PUT /v1/screens/:id/emergency-override`.
 *
 * Pass an http(s) URL to set a full-screen emergency takeover, or `null`
 * to clear it (normal content resumes). The takeover OVERRIDES every
 * other content source (layout/schedule/livestream/playlist/design) at
 * resolver priority 0 — it is a panic lever, not assigned content, so it
 * sits outside the design/playlist/livestream mutex.
 *
 * Shape validation only (string, URL, length). The SSRF check
 * (`isPublicUrl`) that rejects private/loopback/link-local targets is
 * enforced in `ScreensService.setEmergencyOverride` so the same guard
 * applies to every code path that can set the URL.
 */
export class EmergencyOverrideDto {
  @ApiPropertyOptional({
    description:
      'Full-screen emergency takeover URL. Rendered above all other content until cleared. Pass `null` explicitly to clear the override and resume normal content.',
    format: 'uri',
    nullable: true,
    maxLength: 2048,
  })
  @IsOptional()
  @ValidateIf(
    (_object: unknown, value: unknown) => value !== null && value !== undefined,
  )
  @IsString()
  @MaxLength(2048)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  url!: string | null;
}
