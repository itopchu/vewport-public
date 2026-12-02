import { ApiProperty } from '@nestjs/swagger';

/**
 * Response of `POST /v1/player/pairing-code` (Issue 2, device-initiated
 * pairing). The unpaired player displays `code` (big + QR) and polls
 * `POST /v1/player/pairing-status` with `deviceId` until a dashboard binds a
 * screen to it.
 */
export class DevicePairingCodeResponseDto {
  @ApiProperty({
    description:
      'Short pairing code shown on the device (Crockford base32, rendered "XXX-XXX"). The operator scans or types this in the dashboard.',
    example: 'A1B-2CD',
  })
  code!: string;

  @ApiProperty({
    description:
      'Opaque, unguessable device handle (UUID). The device persists it and polls pairing-status with it; never derived from the code.',
    example: 'b8f7c2e1-3a4d-4e5f-9a0b-1c2d3e4f5a6b',
  })
  deviceId!: string;

  @ApiProperty({
    description: 'ISO-8601 timestamp at which this code expires (10 minutes).',
    example: '2026-06-06T12:34:56.000Z',
  })
  expiresAt!: string;
}
