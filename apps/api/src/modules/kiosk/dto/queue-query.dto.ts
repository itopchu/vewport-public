import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

/** Query for the now-serving board + call-next endpoints. */
export class QueueQueryDto {
  @ApiPropertyOptional({ description: 'Scope to one screen; omit for the org-wide queue.', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  screenId?: string;
}
