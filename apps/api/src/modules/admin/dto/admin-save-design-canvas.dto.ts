import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsObject, IsOptional, Min } from 'class-validator';
import type { DesignData } from '@vewport/shared-types';

/**
 * Body shape for `PUT /admin/designs/:id/canvas` — the platform-admin
 * canvas save. Mirrors the tenant {@link SaveCanvasDto} exactly (same
 * `canvasData` / `animationData` / `expectedVersion` contract and
 * optimistic-concurrency semantics) so the admin write path can reuse the
 * tenant `DesignsService.saveCanvas` and keep the version check + the
 * live-binding screen fan-out intact. The `canvasData` blob is opaque to
 * the API; the design-engine owns its internal shape.
 */
export class AdminSaveDesignCanvasDto {
  @ApiProperty({
    description:
      'Full DesignData payload as produced by DesignEngine.serialize(). Opaque to the API.',
    type: 'object',
    additionalProperties: true,
  })
  @IsObject()
  canvasData!: DesignData;

  @ApiPropertyOptional({
    description: 'Animation timeline payload, opaque. Null when unused.',
    type: 'object',
    nullable: true,
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  animationData?: Record<string, unknown> | null;

  @ApiProperty({
    description:
      'Version the admin client is editing against. Server rejects with 409 if designs.current_version has advanced past this.',
    minimum: 1,
    example: 7,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}
