import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { KioskOrderStatus } from '@vewport/shared-types';

/**
 * Body for `PATCH /v1/kiosk/orders/:id/status`. Advances an order through its
 * back-of-house lifecycle. The service enforces which transitions are legal
 * (e.g. a COMPLETED/CANCELLED order is terminal).
 */
export class UpdateOrderStatusDto {
  @ApiProperty({ enum: KioskOrderStatus })
  @IsEnum(KioskOrderStatus)
  status!: KioskOrderStatus;
}
