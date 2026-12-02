import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsObject,
  IsOptional,
  ValidateIf,
} from 'class-validator';
import { ScreenStatus } from '@vewport/shared-types';

const MAX_DEVICE_INFO_BYTES = 4 * 1024;

export class HeartbeatDto {
  @ApiPropertyOptional({
    enum: ScreenStatus,
    description: 'Self-reported status. Defaults to ONLINE server-side if omitted.',
    default: ScreenStatus.ONLINE,
  })
  @IsOptional()
  @IsEnum(ScreenStatus)
  status?: ScreenStatus;

  @ApiPropertyOptional({
    description:
      'Arbitrary device telemetry (app version, OS, screen metrics). Max 4 KB serialized.',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  @ValidateIf((_o: HeartbeatDto, value: unknown) => value !== undefined)
  deviceInfo?: Record<string, unknown>;

  static validateDeviceInfoSize(deviceInfo: Record<string, unknown> | undefined): void {
    if (!deviceInfo) {
      return;
    }
    const serialized = JSON.stringify(deviceInfo);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_DEVICE_INFO_BYTES) {
      throw new Error('deviceInfo exceeds 4KB limit');
    }
  }
}
