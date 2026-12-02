import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { QueueTicketStatus } from '@vewport/shared-types';

/**
 * Body for `PATCH /v1/kiosk/queue/:id/status`. Moves a now-serving ticket
 * (called / served / no-show). The service rejects re-setting a terminal
 * ticket back to WAITING.
 */
export class UpdateQueueTicketDto {
  @ApiProperty({ enum: QueueTicketStatus })
  @IsEnum(QueueTicketStatus)
  status!: QueueTicketStatus;
}
