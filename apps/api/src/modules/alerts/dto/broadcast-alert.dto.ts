import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { AlertScope, AlertSeverity } from '@vewport/shared-types';
import { IsPublicUrl } from '../../../common/validators/is-public-url.validator';

/**
 * Body for `POST /v1/alerts/broadcast` (P2 — Emergency Alert).
 *
 * The CONTENT is exactly one of `message` / `templateId` / `url` — enforced in
 * `AlertsService.broadcast` (a cross-field rule that is clearer as a single
 * guard than three conditional validators). The TARGET is `scope` + `target`:
 *   - `ALL`     → `target` ignored (every screen in the org, samples included — ADR 171).
 *   - `GROUPS`  → `target` is a list of screen-group ids.
 *   - `SCREENS` → `target` is a list of screen ids.
 *
 * Available on EVERY plan tier — Emergency Alert is the procurement filter that
 * unlocks education / healthcare / government, so it is never plan-gated.
 */
export class BroadcastAlertDto {
  @ApiProperty({
    description: 'Targeting scope.',
    enum: AlertScope,
    example: AlertScope.ALL,
  })
  @IsEnum(AlertScope)
  scope!: AlertScope;

  @ApiPropertyOptional({
    description:
      'Target ids: screen-group ids when scope=groups, screen ids when scope=screens. Ignored for scope=all.',
    type: [String],
    maxItems: 500,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  target?: string[];

  @ApiPropertyOptional({
    description:
      'Raw alert message. Synthesized into a full-bleed alert layout (styled by `severity`). Mutually exclusive with `templateId` / `url`.',
    maxLength: 600,
  })
  @IsOptional()
  @IsString()
  @MaxLength(600)
  message?: string;

  @ApiPropertyOptional({
    description:
      'Headline for a `message` alert. A severity-appropriate default is used when omitted.',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({
    description: 'Severity styling for a `message` alert (default `warning`).',
    enum: AlertSeverity,
    example: AlertSeverity.CRITICAL,
  })
  @IsOptional()
  @IsEnum(AlertSeverity)
  severity?: AlertSeverity;

  @ApiPropertyOptional({
    description:
      'Id of an alert layout (an EMERGENCY template, or any org-visible design template). Its canvas is baked as the takeover. Mutually exclusive with `message` / `url`.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  templateId?: string;

  @ApiPropertyOptional({
    description:
      'Public http(s) takeover URL (e.g. an external CAP page). SSRF-guarded server-side. Mutually exclusive with `message` / `templateId`.',
    format: 'uri',
    maxLength: 2048,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @IsPublicUrl()
  url?: string;

  @ApiPropertyOptional({
    description:
      'Emergency MEDIA takeover video URL (public HLS `.m3u8` or progressive `.mp4`). Played full-screen in a real `<video>`, optionally with sound (`withSound`). SSRF-guarded server-side. Mutually exclusive with `message` / `templateId` / `url`.',
    format: 'uri',
    maxLength: 2048,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @IsPublicUrl()
  mediaUrl?: string;

  @ApiPropertyOptional({
    description:
      'Play the `media` alert WITH sound (default false / silent). Only honoured for a direct `<video>`/HLS source; a muted fallback applies if the browser blocks unmuted autoplay. Ignored for non-media alerts.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  withSound?: boolean;

  @ApiProperty({
    description:
      'Auto-restore window in seconds. After this elapses the takeover clears and the prior content resumes (when `autoRestore` is on).',
    minimum: 10,
    maximum: 86400,
    example: 300,
  })
  @IsInt()
  @Min(10)
  @Max(86400)
  durationSec!: number;

  @ApiPropertyOptional({
    description:
      'Automatically clear the alert and restore prior content after `durationSec` (default true). When false the alert stays until cleared manually.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  autoRestore?: boolean;
}
