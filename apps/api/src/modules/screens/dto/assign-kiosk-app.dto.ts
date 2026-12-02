import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, ValidateIf } from 'class-validator';

/**
 * Body for `PUT /v1/screens/:id/kiosk-app`. Binds an interactive Kiosk App to
 * the screen, or clears it (plain signage) when `kioskAppId` is null.
 */
export class AssignKioskAppDto {
  @ApiProperty({
    description: 'Kiosk App UUID to bind, or null to clear the binding.',
    nullable: true,
    format: 'uuid',
  })
  @ValidateIf((o: AssignKioskAppDto) => o.kioskAppId !== null)
  @IsUUID()
  kioskAppId!: string | null;
}
