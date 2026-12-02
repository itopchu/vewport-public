import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Length } from 'class-validator';

export class PairDto {
  @ApiProperty({
    description:
      'Pairing code shown on screen (Crockford base32, 6 chars). Accepts "XXX-XXX" with dash or the raw 6-char form.',
    example: 'A1B-2CD',
    minLength: 6,
    maxLength: 10,
  })
  @IsString()
  @IsNotEmpty()
  @Length(6, 10)
  code!: string;
}
