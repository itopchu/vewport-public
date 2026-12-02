import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import type { PrepareAgentRestoreRequest } from '@vewport/shared-types';

export class PrepareAgentRestoreDto implements PrepareAgentRestoreRequest {
  @ApiProperty({ format: 'uuid', description: 'Original committed publication whose unchanged prior assignment is proposed for a separately reviewed restore' })
  @IsUUID('4')
  publicationOperationId!: string;
}
