import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Length } from 'class-validator';

/**
 * Body of `POST /v1/screens/:id/pair-device` (Issue 2, add-first-then-scan).
 * The operator scans or types the short code an unpaired device is showing;
 * the dashboard sends it here to bind that device to this screen.
 */
export class PairDeviceDto {
  @ApiProperty({
    description:
      'Device pairing code shown on the unpaired player (Crockford base32, 6 chars). Accepts "XXX-XXX" or the raw 6-char form.',
    example: 'A1B-2CD',
    minLength: 6,
    maxLength: 10,
  })
  @IsString()
  @IsNotEmpty()
  @Length(6, 10)
  code!: string;
}
