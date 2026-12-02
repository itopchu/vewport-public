import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';

/**
 * DTOs of the device-auth choose-on-TV flow (SECURITY.md I-38). There is no
 * separate sign-in code or start/poll surface: the operator approves the SAME
 * device pairing code the waiting display shows
 * (`POST /v1/screens/device-auth/approve`), the pairing-status poll delivers
 * the device-claim session, and `GET /v1/player/device-auth/screens` + `POST
 * /v1/player/device-auth/bind` run under it.
 */
export class DeviceAuthBindDto {
  @ApiPropertyOptional({
    description:
      'Id of an existing unpaired screen to claim for this display. Mutually exclusive with `name`.',
    example: '3f6a1c9e-0b2d-4c8e-9f1a-7b6c5d4e3f2a',
  })
  @IsOptional()
  @IsUUID()
  screenId?: string;

  @ApiPropertyOptional({
    description:
      'Name for a brand-new screen to provision and claim in one step. Omit BOTH fields to provision with a server-generated name (remote-only TVs have no text input).',
    example: 'Lobby TV',
    maxLength: 80,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;
}

/** Body of the dashboard-side `POST /v1/screens/device-auth/approve`. */
export class DeviceAuthApproveDto {
  @ApiProperty({
    description:
      'The 6-character user code shown on the TV (dashes/case are normalised server-side).',
    example: 'A2B-3CD',
    minLength: 6,
    maxLength: 8,
  })
  @IsString()
  @IsNotEmpty()
  @Length(6, 8)
  userCode!: string;
}
