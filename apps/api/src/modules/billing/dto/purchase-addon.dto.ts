import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';

export class PurchaseAddonDto {
  @ApiProperty({
    description: 'Number of add-on units to purchase (0 clears the add-on)',
    example: 2,
    minimum: 0,
    maximum: 100,
  })
  @IsInt()
  @Min(0)
  @Max(100)
  quantity!: number;
}
