import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { Membership } from '../organizations/entities/membership.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { Referral } from './entities/referral.entity';
import { SweepsModule } from '../../common/sweeps/sweeps.module';
import { ReferralRewardSchedulerService } from './referral-reward.scheduler.service';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';

/**
 * Referral program module — the ethical give-get advocacy loop.
 *
 * Owns:
 *  - the {@link Referral} entity (`referrals` table);
 *  - the `/v1/referrals` read surface ({@link ReferralsController});
 *  - {@link ReferralsService} — code minting, the signup-time record hook
 *    (called from `AuthService.register`), and the idempotent reward grant;
 *  - {@link ReferralRewardSchedulerService} — the hourly background sweep that
 *    qualifies activated referrals and grants both sides their perk.
 *
 * `Organization` + `Membership` repositories are registered here so the
 * service can mint codes, read activation milestones, and apply plan/limit
 * rewards directly (OrganizationsModule already exports `TypeOrmModule`, so
 * these are harmless re-exports of the same repository tokens).
 *
 * `AuthModule` and `OrganizationsModule` are `forwardRef`-wrapped — they
 * supply the controller's `JwtAuthGuard` and the `TenantGuard`'s
 * `OrganizationsService`. {@link ReferralsService} is exported so `AuthModule`
 * can call `recordReferralAtSignup` inside the register transaction.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Referral, Organization, Membership]),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    // Cross-replica sweep leader lock for the reward sweep (perf 3.2).
    SweepsModule,
  ],
  controllers: [ReferralsController],
  providers: [ReferralsService, ReferralRewardSchedulerService],
  exports: [ReferralsService],
})
export class ReferralsModule {}
