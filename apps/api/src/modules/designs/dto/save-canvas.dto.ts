import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsObject, IsOptional, Min } from 'class-validator';
import type { DesignData } from '@vewport/shared-types';

/**
 * Body shape for PUT /v1/designs/:id/canvas.
 * The `canvasData` blob is an opaque DesignData (see shared-types) — we only
 * validate that it's an object; the design-engine owns the internal shape.
 */
export class SaveCanvasDto {
  @ApiProperty({
    description:
      'Full DesignData payload as produced by DesignEngine.serialize(). Opaque to the API.',
    type: 'object',
    additionalProperties: true,
  })
  @IsObject()
  canvasData!: DesignData;

  @ApiPropertyOptional({
    description: 'Animation timeline payload, opaque. Null until Phase 5.',
    type: 'object',
    nullable: true,
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  animationData?: Record<string, unknown> | null;

  @ApiProperty({
    description:
      'Version the client is editing against. Server rejects with 409 if designs.current_version has advanced past this.',
    minimum: 1,
    example: 7,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}
