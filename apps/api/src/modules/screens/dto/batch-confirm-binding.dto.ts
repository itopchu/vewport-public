import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsString,
  IsUUID,
  Length,
  ValidateNested,
} from 'class-validator';
import { MAX_BATCH_CONFIRM_BINDINGS } from '@vewport/shared-types';

/**
 * One (screenId, deviceId) pair inside a {@link BatchConfirmBindingDto}. Carries
 * the exact two inputs the single `POST /v1/screens/:id/confirm-binding`
 * endpoint takes — the screen id is in the body here so several deferred
 * bindings (e.g. every tile of a video wall) can be confirmed at once.
 */
export class BatchConfirmBindingItemDto {
  @ApiProperty({
    description:
      'Screen whose deferred mutual-confirmation binding is being finalized. Must belong to the caller’s organization.',
    format: 'uuid',
    example: '33333333-3333-4333-8333-333333333333',
  })
  @IsUUID('4')
  screenId!: string;

  @ApiProperty({
    description:
      'Opaque device handle from that screen’s pair-device verification response.',
    example: 'b8f7c2e1-3a4d-4e5f-9a0b-1c2d3e4f5a6b',
    minLength: 8,
    maxLength: 64,
  })
  @IsString()
  @IsNotEmpty()
  @Length(8, 64)
  deviceId!: string;
}

/**
 * Body of `POST /v1/screens/confirm-bindings` (pairing-redesign P2.1 batch
 * finalize). Confirms several pending mutual-confirmation bindings in one
 * request, fanning out over the EXISTING single-item `confirmBinding` service
 * method. Each item is processed independently — one failing item (bad/expired
 * phrase, already paired, not-found, forbidden) never aborts the others.
 */
export class BatchConfirmBindingDto {
  @ApiProperty({
    description:
      '(screenId, deviceId) pairs to confirm, e.g. every tile of a video wall. Processed in isolation; per-item results are returned in request order.',
    type: [BatchConfirmBindingItemDto],
    minItems: 1,
    maxItems: MAX_BATCH_CONFIRM_BINDINGS,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_CONFIRM_BINDINGS)
  @ValidateNested({ each: true })
  @Type(() => BatchConfirmBindingItemDto)
  confirmations!: BatchConfirmBindingItemDto[];
}
