import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthPairModule } from '../../common/auth-pair/auth-pair.module';
import { LimitsModule } from '../../common/limits/limits.module';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { MailModule } from '../../mail/mail.module';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { EnrollmentToken } from './entities/enrollment-token.entity';
import { Invitation } from './entities/invitation.entity';
import { Organization } from './entities/organization.entity';
import { OrganizationAccessRule } from './entities/organization-access-rule.entity';
import { OrganizationDomain } from './entities/organization-domain.entity';
import { OrganizationJoinRequest } from './entities/organization-join-request.entity';
import { Membership } from './entities/membership.entity';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { JoinRequestsController } from './join-requests.controller';
import { JoinRequestsAdminController } from './join-requests-admin.controller';
import { JoinRequestsService } from './join-requests.service';
import { OrganizationAccessPolicyController } from './organization-access-policy.controller';
import { OrganizationAccessPolicyService } from './organization-access-policy.service';
import { OrganizationDomainsController } from './organization-domains.controller';
import { OrganizationDomainsService } from './organization-domains.service';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';
import { SweepsModule } from '../../common/sweeps/sweeps.module';
import { OrganizationRetentionService } from './organization-retention.service';
import { EnrollmentTokenService } from './services/enrollment-token.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Organization,
      Membership,
      Invitation,
      EnrollmentToken,
      OrganizationDomain,
      OrganizationAccessRule,
      OrganizationJoinRequest,
    ]),
    LimitsModule,
    forwardRef(() => AuthModule),
    forwardRef(() => UsersModule),
    forwardRef(() => AuditLogModule),
    forwardRef(() => WebhooksModule),
    MailModule,
    // Cross-replica sweep leader lock for the retention sweep (perf 3.2).
    SweepsModule,
    // Auth-pair cache (SECURITY.md I-32): OrganizationsService serves the
    // TenantGuard membership half; MembersService DELs pairs on membership
    // writes.
    AuthPairModule,
  ],
  controllers: [
    OrganizationsController,
    MembersController,
    OrganizationDomainsController,
    OrganizationAccessPolicyController,
    // ADR 182 (GitHub-model membership): cross-org invitation inbox + join requests.
    InvitationsController,
    JoinRequestsController,
    JoinRequestsAdminController,
  ],
  providers: [
    OrganizationsService,
    MembersService,
    // ADR 182 (GitHub-model membership).
    InvitationsService,
    JoinRequestsService,
    OrganizationRetentionService,
    // SECURITY: domain-ownership authority behind the SAML JIT gate (P0 fix).
    OrganizationDomainsService,
    // Invitation allow/block policy on top of verified domains (ADR 176, I-34).
    OrganizationAccessPolicyService,
    // Enrollment tokens — no-code provisioning (pairing-redesign P3.1). Exported
    // so the player-api self-enroll endpoint can validate + consume a token.
    EnrollmentTokenService,
    TenantGuard,
    RolesGuard,
  ],
  exports: [
    LimitsModule,
    OrganizationsService,
    MembersService,
    // Exported so SamlService can gate JIT provisioning on proven domain ownership.
    OrganizationDomainsService,
    OrganizationAccessPolicyService,
    EnrollmentTokenService,
    TenantGuard,
    RolesGuard,
    TypeOrmModule,
  ],
})
export class OrganizationsModule {}
