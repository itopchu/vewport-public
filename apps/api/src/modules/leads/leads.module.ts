import { Module } from '@nestjs/common';

import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';
import { ZohoCrmService } from './zoho-crm.service';

/**
 * Public contact-form lead capture. ConfigModule is global, so the CRM
 * provider reads `CRM_PROVIDER` + `ZOHO_CRM_*` straight from ConfigService.
 */
@Module({
  controllers: [LeadsController],
  providers: [LeadsService, ZohoCrmService],
})
export class LeadsModule {}
