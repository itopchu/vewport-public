import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

export class AdminTotpActivateDto {
  @ApiProperty({ description: '6-digit authenticator code confirming setup', example: '123456' })
  @IsString()
  @Length(6, 6)
  code!: string;
}
