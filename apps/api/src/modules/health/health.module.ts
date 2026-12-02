import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { HealthController } from './health.controller';
import { LivenessController } from './liveness.controller';
import { HealthResponseInterceptor } from './health-response.interceptor';
import { RedisHealthIndicator } from './indicators/redis.health';
import { StorageHealthIndicator } from './indicators/storage.health';

@Module({
  imports: [TerminusModule],
  controllers: [HealthController, LivenessController],
  providers: [
    RedisHealthIndicator,
    StorageHealthIndicator,
    HealthResponseInterceptor,
  ],
})
export class HealthModule {}
