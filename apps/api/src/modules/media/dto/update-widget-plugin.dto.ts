import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import type { WidgetPluginStatus } from '@vewport/shared-types';

/**
 * Body of `PATCH /v1/widget-plugins/:id` (ADR 183) — enable/disable and/or
 * rename an installed plugin. Both fields optional; at least one should be set
 * (an empty body is a no-op the service tolerates). `draft` is not settable via
 * the API (a stored plugin is always at least `active`/`disabled`).
 */
export class UpdateWidgetPluginDto {
  @ApiPropertyOptional({
    description: 'New display name for the plugin.',
    minLength: 1,
    maxLength: 120,
    example: 'Lobby Directory',
  })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  // No CSS/markup-hostile characters — the name is shown in the designer palette.
  @Matches(/^[\p{L}\p{N} _.-]+$/u, {
    message: 'name may contain only letters, numbers, spaces, and _ . - characters',
  })
  name?: string;

  @ApiPropertyOptional({
    description:
      "Lifecycle status. 'active' plugins ship to players; 'disabled' plugins " +
      'are hidden from the palette and never delivered.',
    enum: ['active', 'disabled'],
    example: 'disabled',
  })
  @IsOptional()
  @IsIn(['active', 'disabled'])
  status?: Extract<WidgetPluginStatus, 'active' | 'disabled'>;
}
