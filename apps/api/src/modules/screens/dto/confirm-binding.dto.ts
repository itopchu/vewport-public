import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Length } from 'class-validator';

/**
 * Body of `POST /v1/screens/:id/confirm-binding` (pairing-redesign P2.1, phase
 * 2). After `POST /v1/screens/:id/pair-device` returns a verification phrase
 * (mutual-confirmation flow), the operator confirms the on-screen phrase
 * matches and the dashboard sends the deviceId here to mint the token. The
 * deviceId is the opaque handle returned in the phase-1 `verification` block.
 */
export class ConfirmBindingDto {
  @ApiProperty({
    description:
      'Opaque device handle from the pair-device verification response. The screen token is minted only once the operator confirms the on-screen phrase.',
    example: 'b8f7c2e1-3a4d-4e5f-9a0b-1c2d3e4f5a6b',
    minLength: 8,
    maxLength: 64,
  })
  @IsString()
  @IsNotEmpty()
  @Length(8, 64)
  deviceId!: string;
}
