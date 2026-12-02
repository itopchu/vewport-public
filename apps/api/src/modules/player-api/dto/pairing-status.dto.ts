import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Length } from 'class-validator';

/**
 * Body of `POST /v1/player/pairing-status` (Issue 2, device-initiated
 * pairing). The unpaired player polls with the opaque `deviceId` it received
 * from `POST /v1/player/pairing-code`.
 */
export class PairingStatusDto {
  @ApiProperty({
    description:
      'Opaque device handle returned by POST /v1/player/pairing-code. The player polls with it until a dashboard binds a screen.',
    example: 'b8f7c2e1-3a4d-4e5f-9a0b-1c2d3e4f5a6b',
    minLength: 8,
    maxLength: 64,
  })
  @IsString()
  @IsNotEmpty()
  @Length(8, 64)
  deviceId!: string;
}
