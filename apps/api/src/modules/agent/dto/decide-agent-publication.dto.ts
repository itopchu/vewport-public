import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsUUID, ValidateIf } from 'class-validator';
import type { AgentPublicationDecisionKind, DecideAgentPublicationRequest } from '@vewport/shared-types';

export class DecideAgentPublicationDto implements DecideAgentPublicationRequest {
  @ApiProperty({ format: 'uuid', description: 'Stable nonce for this exact human decision; reuse after an uncertain reply' })
  @IsUUID('4') clientNonce!: string;
  @ApiProperty({ enum: ['approved', 'rejected'] })
  @IsIn(['approved', 'rejected']) decision!: AgentPublicationDecisionKind;
  @ApiProperty({ format: 'uuid', nullable: true, description: 'Latest decision displayed during review, or null before the first decision' })
  @ValidateIf((_object: unknown, value: unknown) => value !== null)
  @IsUUID('4') expectedDecisionId!: string | null;
}
