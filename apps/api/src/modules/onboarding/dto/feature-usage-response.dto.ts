import { ApiProperty } from '@nestjs/swagger';
import type { FeatureUsage } from '@vewport/shared-types';

/**
 * Which optional features the org has actually used, as returned by
 * `GET /v1/onboarding/feature-usage`.
 *
 * Consumed by the contextual-tip surfaces so a tip is only shown while the
 * tool it teaches is still unused. Each flag is a cheap org-scoped `EXISTS`
 * probe — no counts, no rows.
 */
export class FeatureUsageResponseDto implements FeatureUsage {
  @ApiProperty({
    description: 'True once the org has at least one schedule rule.',
    example: true,
  })
  schedules!: boolean;

  @ApiProperty({
    description: 'True once the org has at least one screen group.',
    example: false,
  })
  screenGroups!: boolean;

  @ApiProperty({
    description:
      'True once at least one design carries animation data. Probed server-side because the designs list endpoint omits `animationData`.',
    example: false,
  })
  animations!: boolean;

  @ApiProperty({
    description: 'True once the org has at least one video wall.',
    example: false,
  })
  videoWalls!: boolean;
}
