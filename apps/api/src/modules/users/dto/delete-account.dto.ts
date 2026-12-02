import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Re-authentication payload for irreversible account deletion. The valid
 * session alone is not enough — the caller must also prove possession of the
 * password AND retype the account email, mirroring the deliberate friction of
 * GitHub/Stripe-style "type to confirm" danger zones.
 */
export class DeleteAccountDto {
  @ApiProperty({
    description: 'The account password, re-entered to confirm the deletion.',
    example: 'correct horse battery staple',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password!: string;

  @ApiProperty({
    description:
      'The account email, retyped exactly (case-insensitive) as a final confirmation gate.',
    example: 'ada@example.com',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  confirmEmail!: string;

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
