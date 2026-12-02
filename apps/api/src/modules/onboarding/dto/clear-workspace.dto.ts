import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Re-authentication payload for the irreversible "Clear workspace" reset. A
 * valid OWNER session is not enough — the caller must also prove possession of
 * the password AND retype the workspace name, mirroring the deliberate friction
 * of the account-deletion danger zone (GitHub/Stripe "type to confirm" style).
 * When the account has two-factor enabled a step-up code is mandatory too.
 */
export class ClearWorkspaceDto {
  @ApiProperty({
    description: 'The account password, re-entered to confirm the reset.',
    example: 'correct horse battery staple',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password!: string;

  @ApiProperty({
    description:
      'The workspace (organization) name, retyped exactly (case-insensitive) as a final confirmation gate.',
    example: 'Acme Signage',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  confirmName!: string;

  @ApiPropertyOptional({
    description:
      'Authenticator (TOTP) code or an unused recovery code. REQUIRED when the account has two-factor authentication enabled.',
    example: '123456',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  totpCode?: string;
}
