import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

/**
 * Body for `POST /v1/screens/:id/publish` (P3 — the agent one-call publish).
 * Provide EXACTLY ONE of `designId` / `mediaId`; the server wraps it in a
 * single-item playlist and assigns it to the screen. The "exactly one" rule is
 * enforced in `ScreensService.publishContentToScreen` so the 400 message is
 * specific.
 */
export class PublishToScreenDto {
  @ApiPropertyOptional({
    description: 'A design to publish full-screen (auto-wrapped into a playlist).',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  designId?: string;

  @ApiPropertyOptional({
    description:
      'A media asset (e.g. a generated image) to publish full-bleed (auto-wrapped into a playlist).',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  mediaId?: string;
}
