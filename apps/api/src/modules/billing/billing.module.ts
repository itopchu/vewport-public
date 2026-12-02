import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { StorageUsageModule } from '../../common/storage-usage/storage-usage.module';
import { AuthModule } from '../auth/auth.module';
import { LifecycleModule } from '../lifecycle/lifecycle.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { ScreensModule } from '../screens/screens.module';
import { UsersModule } from '../users/users.module';
import { Membership } from '../organizations/entities/membership.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { Screen } from '../screens/entities/screen.entity';
import { VideoWallTile } from '../video-walls/entities/video-wall-tile.entity';
import { BillingController } from './billing.controller';
import { SweepsModule } from '../../common/sweeps/sweeps.module';
import { BillingGraceService } from './billing-grace.service';
import { BillingService } from './billing.service';
import { BillingUsageService } from './billing-usage.service';
import { BillingEvent } from './entities/billing-event.entity';
import { StripeService } from './stripe.service';
import { SoftwareHostingStatusService } from './software-hosting-status.service';
import { BillingNoticeService } from './billing-notice.service';
import { BillingNoticeIntent } from './entities/billing-notice-intent.entity';

@Module({
  imports: [
    // Cross-replica sweep leader lock for the billing-grace sweep (perf 3.2).
    SweepsModule,
    // Screen feeds the read-only usage snapshot's non-sample screen count;
    // StorageUsageModule supplies the true storage footprint — the SAME
    // sources LimitsGuard reads, so the in-app nudge and the hard guard never
    // disagree. Membership stays for BillingService.notifyOwners (dunning /
    // quota notices to org owners) — no seat counting (ADR-174).
    // VideoWallTile feeds the grace sweep's paired-tile count (paired displays =
    // paired screens + paired tiles); the same predicate ScreenQuotaService uses.
    TypeOrmModule.forFeature([BillingEvent, BillingNoticeIntent, Organization, Screen, Membership, VideoWallTile]),
    StorageUsageModule,
    // LifecycleService routes the transactional dunning / quota notices
    // through the same fire-once send ledger as every other account email.
    LifecycleModule,
    // ScreensService lets the grace sweep disable excess screens through
    // the normal update path (blackout + socket fan-out). forwardRef
    // because ScreensModule's own import graph reaches modules that
    // forwardRef back through Auth/Organizations.
    forwardRef(() => ScreensModule),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => UsersModule),
  ],
  controllers: [BillingController],
  providers: [StripeService, BillingService, BillingUsageService, BillingGraceService, SoftwareHostingStatusService, BillingNoticeService],
  exports: [BillingService, StripeService],
})
export class BillingModule {}
