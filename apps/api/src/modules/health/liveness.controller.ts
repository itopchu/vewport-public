import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';

/**
 * Cheap liveness probe at `/v1/healthz`.
 *
 * Distinct from `/health` (the Terminus *readiness* check, which pings
 * the database, Redis and object storage): liveness answers only "is
 * the process up and serving HTTP?" with no dependency I/O — so an
 * orchestrator or uptime monitor can poll it on a tight interval
 * without generating load. `/health` stays the dependency-aware check.
 *
 * Unlike `HealthController` (mounted at `/health`, excluded from the
 * global `v1` prefix), this controller keeps the prefix so the probe
 * resolves at `/v1/healthz`.
 */
@ApiTags('Health')
@SkipThrottle()
@Controller('healthz')
export class LivenessController {
  @Get()
  @ApiOperation({
    summary: 'Liveness probe — the process is up (no dependency checks)',
  })
  check(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
