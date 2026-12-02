import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class OrderItemInputDto {
  @ApiProperty({ description: 'Catalog item id being ordered.' })
  @IsString()
  @MaxLength(64)
  catalogItemId!: string;

  @ApiProperty({ minimum: 1, maximum: 99 })
  @IsInt()
  @Min(1)
  @Max(99)
  quantity!: number;

  @ApiPropertyOptional({ type: [String], description: 'Free-form modifier labels (e.g. "No onions").' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(20)
  modifiers?: string[];
}

/**
 * Body for `POST /v1/kiosk/orders` (and the `order:submit` kiosk event). Item
 * prices are resolved server-side from the referenced catalog — the client's
 * prices are never trusted. Submitting issues a now-serving queue number.
 */
export class SubmitOrderDto {
  @ApiProperty({ description: 'Screen the order was placed on.', format: 'uuid' })
  @IsUUID()
  screenId!: string;

  @ApiProperty({ description: 'Catalog the items are priced from.', format: 'uuid' })
  @IsUUID()
  catalogId!: string;

  @ApiProperty({ type: [OrderItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => OrderItemInputDto)
  items!: OrderItemInputDto[];

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
