import { BadRequestException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { SoftwareHostingStatus } from '@vewport/shared-types';
import { isUUID } from 'class-validator';
import { Repository } from 'typeorm';
import type { EnvConfig } from '../../config/app.config';
import { Organization } from '../organizations/entities/organization.entity';
import { isFreeExpired, resolveFreeExpiresAt } from '../organizations/organizations.service';
import { verifySoftwarePurchaseProof } from './software-purchase-proof.util';

/** Read-only P4.1 foundation: never grants rights, calls a provider or mutates billing. */
@Injectable()
export class SoftwareHostingStatusService {
  private readonly logger = new Logger(SoftwareHostingStatusService.name);

  constructor(
    @InjectRepository(Organization) private readonly organizations: Repository<Organization>,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async getStatus(orgId: string): Promise<SoftwareHostingStatus> {
    if (!this.config.get('SOFTWARE_PURCHASE_STATUS_ENABLED', { infer: true })) {
      throw new NotFoundException('Software purchase status is not enabled.');
    }
    if (!isUUID(orgId, '4')) throw new BadRequestException('A valid workspace identity is required.');
    const now = new Date();
    let organization: Organization | null;
    try {
      organization = await this.organizations.findOne({
        where: { id: orgId },
        select: { id: true, plan: true, stripeSubscriptionId: true, freeExpiresAt: true, createdAt: true, pastDueSince: true },
      });
    } catch (_error: unknown) {
      this.logger.error('Software and hosting status storage read failed', new Error('Sanitized status storage failure').stack);
      throw new InternalServerErrorException('Software and hosting status is unavailable.');
    }
    if (!organization) throw new NotFoundException('Workspace not found.');
    const software = verifySoftwarePurchaseProof(
      this.config.get('SOFTWARE_PURCHASE_PROOF', { infer: true }),
      this.config.get('SOFTWARE_PURCHASE_PUBLIC_KEYS', { infer: true }),
      this.config.get('SOFTWARE_PURCHASE_PROOF_MAX_BYTES', { infer: true }),
    );
    return {
      verificationScope: 'purchase-proof-authenticity', software,
      hosting: { source: 'database', plan: organization.plan, subscriptionPresent: organization.stripeSubscriptionId !== null,
        freeExpiresAt: resolveFreeExpiresAt(organization)?.toISOString() ?? null,
        freeExpired: isFreeExpired(organization, now), pastDueSince: organization.pastDueSince?.toISOString() ?? null },
    };
  }
}
