import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

/**
 * First-time password for a federated (Google / Apple) account that has no
 * local password yet. Same policy as registration (≥12 chars, a letter and a
 * number) so OAuth-provisioned accounts end up exactly as strong as
 * email/password ones — Vewport keeps no password-less accounts.
 */
export class SetPasswordDto {
  @ApiProperty({
    description: 'The local password to set (min 12 chars, a letter and a number).',
    example: 'correct horse battery staple 7',
    minLength: 8,
    maxLength: 128,
  })
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @MaxLength(128)
  @Matches(/[A-Za-z]/, { message: 'Password must contain a letter' })
  @Matches(/[0-9]/, { message: 'Password must contain a number' })
  password!: string;
}
