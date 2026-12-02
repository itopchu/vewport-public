import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import type { PrepareAgentPublicationRequest } from '@vewport/shared-types';

export class PrepareAgentPublicationDto implements PrepareAgentPublicationRequest {
  @ApiProperty({ format: 'uuid', description: 'Original completed immutable text-design operation' })
  @IsUUID('4')
  draftOperationId!: string;

  @ApiProperty({ format: 'uuid', description: 'One currently permitted screen in this workspace' })
  @IsUUID('4')
  screenId!: string;
}
