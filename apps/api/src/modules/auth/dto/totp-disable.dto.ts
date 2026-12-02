import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class TotpDisableDto {
  @ApiProperty({ description: 'Current account password (re-auth to disable 2FA)' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}
