import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

/**
 * Body for `POST /v1/kiosk/apps/:id/clone` and
 * `POST /v1/kiosk/catalogs/:id/clone`. Replicates a kiosk app (and its menu) or
 * a catalog from the active (source) site into another site in the SAME org —
 * because most stores share the same kiosk setup. The source site is taken from
 * the active `@Site()`; `targetSiteId` is validated to belong to the org.
 */
export class CloneToSiteDto {
  @ApiProperty({
    description: 'Destination site (location) in the same org to clone into.',
    format: 'uuid',
  })
  @IsUUID()
  targetSiteId!: string;
}
