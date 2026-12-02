import { Module } from '@nestjs/common';
import { PairingService } from './pairing.service';

/**
 * Pairing codes are backed by Redis TTL. The RedisModule is @Global, so no
 * imports are needed here.
 */
@Module({
  providers: [PairingService],
  exports: [PairingService],
})
export class PairingModule {}
