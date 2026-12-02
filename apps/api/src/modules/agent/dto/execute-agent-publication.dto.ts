import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import type { ExecuteAgentPublicationRequest } from '@vewport/shared-types';

export class ExecuteAgentPublicationDto implements ExecuteAgentPublicationRequest {
  @ApiProperty({ format: 'uuid', description: 'The exact current approved human decision. A completed retry must use its original decision.' })
  @IsUUID('4')
  approvedDecisionId!: string;
}
