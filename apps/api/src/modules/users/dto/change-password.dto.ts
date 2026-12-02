import { ApiProperty } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class ChangePasswordDto {
  @ApiProperty({
    description: 'Current account password (must match stored hash)',
    minLength: 1,
    maxLength: 128,
    example: 'Sup3rSecretPw123',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  currentPassword!: string;

  @ApiProperty({
    description:
      'New password — min 12 characters, must include at least one letter and one number',
    minLength: 8,
    maxLength: 128,
    example: 'N3wSup3rSecretPw!',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @Matches(/[A-Za-z]/, { message: 'newPassword must contain at least one letter' })
  @Matches(/[0-9]/, { message: 'newPassword must contain at least one number' })
  newPassword!: string;
}
