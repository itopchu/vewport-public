import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

export class FxQueryDto {
  @ApiProperty({
    description: 'ISO 4217 base currency code',
    example: 'USD',
  })
  @IsString()
  @Matches(/^[A-Za-z]{3}$/, {
    message: 'base must be a 3-letter ISO 4217 currency code',
  })
  base!: string;

  @ApiProperty({
    description: 'ISO 4217 quote currency code',
    example: 'EUR',
  })
  @IsString()
  @Matches(/^[A-Za-z]{3}$/, {
    message: 'quote must be a 3-letter ISO 4217 currency code',
  })
  quote!: string;
}
