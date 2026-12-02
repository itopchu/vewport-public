import { ApiProperty } from '@nestjs/swagger';
import type { OrgFont, OrgFontFormat } from '@vewport/shared-types';

/**
 * Swagger view of an {@link OrgFont} (ADR 179). The wire shape is exactly the
 * shared `OrgFont` type — this class exists only to document the response in
 * OpenAPI. Built by {@link FontsService.toOrgFont}.
 */
export class OrgFontResponseDto implements OrgFont {
  @ApiProperty({
    format: 'uuid',
    description: 'The backing FONT-type MediaAsset id (org-scoped).',
  })
  id!: string;

  @ApiProperty({
    description:
      'The CSS/display family name the operator gave this face. Text elements ' +
      'persist this as their fontFamily and the designer/player register the ' +
      'FontFace under it.',
    example: 'Acme Brand Sans',
  })
  family!: string;

  @ApiProperty({
    description:
      'The env-selected media delivery URL. In prod TOKEN mode the stable, ' +
      'immutable /m/<token>/<key> gateway path (identical across payload ' +
      'refreshes); in dev a short-lived presigned GET.',
  })
  url!: string;

  @ApiProperty({
    enum: ['woff2', 'woff', 'ttf', 'otf'],
    description: 'Container format, for the FontFace source format() hint.',
  })
  format!: OrgFontFormat;
}
