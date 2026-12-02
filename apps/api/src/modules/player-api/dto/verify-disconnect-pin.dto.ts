import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Matches } from 'class-validator';
import type { VerifyDisconnectPinRequest } from '@vewport/shared-types';

/**
 * Body of `POST /v1/player/verify-disconnect-pin` (pairing-redesign P2.4).
 *
 * An authenticated screen (device token) submits the operator-entered PIN over
 * TLS; the server compares its sha256 hash to the screen's org's stored
 * `disconnect_pin_hash`. The plaintext PIN is collected, posted, and discarded
 * by the player — never persisted device-side, and never stored/logged here.
 */
export class VerifyDisconnectPinDto implements VerifyDisconnectPinRequest {
  @ApiProperty({
    description:
      'The operator-entered disconnect PIN to verify. 4..8 digits — matches the set-PIN constraint on PATCH /v1/organizations/me.',
    example: '1234',
    minLength: 4,
    maxLength: 8,
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[0-9]{4,8}$/, {
    message: 'pin must be 4 to 8 digits',
  })
  pin!: string;
}
