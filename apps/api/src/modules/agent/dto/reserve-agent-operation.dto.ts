import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, IsUUID, Matches } from 'class-validator';
import { AGENT_OPERATION_ACTIONS, type AgentOperationAction, type ReserveAgentOperationRequest } from '@vewport/shared-types';

export class ReserveAgentOperationDto implements ReserveAgentOperationRequest {
  @ApiProperty({ format: 'uuid', description: 'Client request nonce. Deduplicated only within server retention.' })
  @IsUUID('4')
  clientNonce!: string;

  @ApiProperty({ enum: AGENT_OPERATION_ACTIONS })
  @IsIn(AGENT_OPERATION_ACTIONS)
  action!: AgentOperationAction;

  @ApiProperty({ pattern: '^[a-f0-9]{64}$', minLength: 64, maxLength: 64, description: 'Normalized request SHA-256; never a credential or approval.' })
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  requestFingerprint!: string;
}
