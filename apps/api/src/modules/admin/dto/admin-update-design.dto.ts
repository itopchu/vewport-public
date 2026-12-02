import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Length } from 'class-validator';

/**
 * Body shape for `PATCH /admin/designs/:id` — the platform-admin design
 * metadata update. Only the rename is exposed here (the admin editor's
 * File ▸ Rename); description / tags are deliberately out of scope for the
 * admin surface. The single field mirrors the tenant
 * {@link UpdateDesignDto} name validation.
 */
export class AdminUpdateDesignDto {
  @ApiPropertyOptional({
    description: 'New design name.',
    minLength: 1,
    maxLength: 255,
    example: 'Welcome screen',
  })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  name?: string;
}
