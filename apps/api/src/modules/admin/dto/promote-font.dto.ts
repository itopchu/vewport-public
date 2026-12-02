import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

/** Body of POST /admin/fonts/promote — the FONT media asset to make global. */
export class PromoteFontDto {
  @ApiProperty({
    description:
      'The id of an org-uploaded FONT media asset to promote to a global font (available to every org).',
    format: 'uuid',
  })
  @IsUUID('4')
  assetId!: string;
}
