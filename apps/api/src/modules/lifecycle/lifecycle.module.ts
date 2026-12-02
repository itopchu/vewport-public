import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Organization } from '../organizations/entities/organization.entity';
import { Membership } from '../organizations/entities/membership.entity';
import { User } from '../users/entities/user.entity';
import { LifecycleSend } from './entities/lifecycle-send.entity';
import { LifecycleConsentService } from './lifecycle-consent.service';
import { UnsubscribeService } from './unsubscribe.service';
import { LifecycleService } from './lifecycle.service';
import { SweepsModule } from '../../common/sweeps/sweeps.module';
import { StorageUsageModule } from '../../common/storage-usage/storage-usage.module';
import { LifecycleSchedulerService } from './lifecycle-scheduler.service';
import { EmailPreferencesService } from './email-preferences.service';
import { EmailPreferencesController } from './email-preferences.controller';

/**
 * Lifecycle / marketing email. MailService is global (MailModule is @Global),
 * so only the entities used directly are registered here. Exports the gated
 * sender + consent gate so the referrals module can route its outbound email
 * through the same consent-respecting path.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([User, Organization, Membership, LifecycleSend]),
    // Cross-replica sweep leader lock for the lifecycle sweep (perf 3.2).
    SweepsModule,
    StorageUsageModule,
  ],
  controllers: [EmailPreferencesController],
  providers: [
    LifecycleConsentService,
    UnsubscribeService,
    LifecycleService,
    LifecycleSchedulerService,
    EmailPreferencesService,
  ],
  exports: [LifecycleService, LifecycleConsentService, UnsubscribeService],
})
export class LifecycleModule {}
