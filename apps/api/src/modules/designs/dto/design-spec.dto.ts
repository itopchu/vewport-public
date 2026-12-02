import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  Matches,
} from 'class-validator';
import {
  DESIGN_SPEC_HEX_COLOR,
  DESIGN_SPEC_LIMITS,
  type DesignSpec,
  type DesignSpecBlock,
} from '@vewport/shared-types';

/**
 * P3 — body for `POST /v1/designs/from-spec`. The agent design contract: a
 * stacked list of typed blocks the server lays out into a real design. Per-block
 * shape (text/rect/image) is validated in `DesignsService.createFromSpec` so the
 * error messages are specific (and image blocks get clear "use media instead"
 * guidance) without a brittle class-validator discriminated-union setup.
 */
export class DesignSpecDto implements DesignSpec {
  @ApiProperty({ description: 'Design name.', maxLength: 255, example: 'Lunch special' })
  @IsString()
  @Length(1, DESIGN_SPEC_LIMITS.nameLength)
  name!: string;

  @ApiPropertyOptional({
    description: 'Canvas width px (default 1920).',
    minimum: 320,
    maximum: 7680,
  })
  @IsOptional()
  @IsInt()
  @Min(DESIGN_SPEC_LIMITS.minWidth)
  @Max(DESIGN_SPEC_LIMITS.maxWidth)
  width?: number;

  @ApiPropertyOptional({
    description: 'Canvas height px (default 1080).',
    minimum: 240,
    maximum: 4320,
  })
  @IsOptional()
  @IsInt()
  @Min(DESIGN_SPEC_LIMITS.minHeight)
  @Max(DESIGN_SPEC_LIMITS.maxHeight)
  height?: number;

  @ApiPropertyOptional({
    description: 'Page background hex (default #0B0B10).',
    example: '#0B0B10',
  })
  @IsOptional()
  @IsString()
  @Length(1, 32)
  @Matches(DESIGN_SPEC_HEX_COLOR)
  background?: string;

  @ApiProperty({
    description:
      'Top-to-bottom stack of blocks. Each: {type:"heading"|"subheading"|"body", text, align?, color?} or {type:"rect", color, height?}. (Image blocks are not supported here — create media and publish it instead.)',
    isArray: true,
    minItems: 1,
    maxItems: DESIGN_SPEC_LIMITS.blockCount,
    example: [
      { type: 'heading', text: "Today's special" },
      { type: 'body', text: 'Soup + sandwich — €8.50' },
    ],
  })
  // Each block's shape (type + required fields, image-block rejection) is
  // validated in DesignsService.createFromSpec so the 400s are specific; the
  // DTO only bounds the array. `whitelist` does not strip these plain-object
  // elements (they are not a nested @Type class), so they reach the service intact.
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(DESIGN_SPEC_LIMITS.blockCount)
  // Without an explicit element type, enableImplicitConversion transforms
  // each plain block into an Array carrying named properties. Shared parsing
  // correctly rejects that malformed shape. Keep objects as objects.
  @Type(() => Object)
  blocks!: DesignSpecBlock[];
}
