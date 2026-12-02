import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';

export class AcceptInviteDto {
  @ApiProperty({
    description: 'Invitation token received in the invite email (base64url)',
    example: 'F7k...XYZ',
  })
  @IsString()
  @IsNotEmpty()
  @Length(16, 512)
  token!: string;

  @ApiProperty({
    description: 'New account password — min 12 characters, must include letter and number',
    minLength: 8,
    maxLength: 128,
    example: 'Sup3rSecretPw123',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @Matches(/[A-Za-z]/, { message: 'password must contain at least one letter' })
  @Matches(/[0-9]/, { message: 'password must contain at least one number' })
  password!: string;

  @ApiProperty({
    description: 'First name (overrides the placeholder set at invite time)',
    example: 'Ada',
    maxLength: 100,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 100)
  firstName!: string;

  @ApiProperty({
    description: 'Last name (overrides the placeholder set at invite time)',
    example: 'Lovelace',
    maxLength: 100,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 100)
  lastName!: string;
}
