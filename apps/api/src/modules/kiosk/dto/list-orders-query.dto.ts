import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { KioskOrderStatus } from '@vewport/shared-types';

/** Query for `GET /v1/kiosk/orders` — the live order feed (KDS / CFD). */
export class ListOrdersQueryDto {
  @ApiPropertyOptional({ enum: KioskOrderStatus, description: 'Filter by order status.' })
  @IsOptional()
  @IsEnum(KioskOrderStatus)
  status?: KioskOrderStatus;

  @ApiPropertyOptional({ description: 'Filter to one screen.', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  screenId?: string;
}
