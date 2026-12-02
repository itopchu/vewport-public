import { Injectable, Logger } from '@nestjs/common';

import { CreateLeadDto } from './dto/create-lead.dto';
import { ZohoCrmService } from './zoho-crm.service';

/**
 * Orchestrates a public contact-form submission:
 *   1. Drops honeypot-tripped submissions silently (still a 200 for the bot).
 *   2. Forwards genuine leads to the CRM seam (Zoho CRM EU, or a no-op when
 *      `CRM_PROVIDER=none`).
 *
 * `ZohoCrmService.createLead` swallows + logs its own errors, so `submit`
 * never throws on a CRM outage — the form always succeeds.
 */
@Injectable()
export class LeadsService {
  private readonly logger = new Logger(LeadsService.name);

  constructor(private readonly crm: ZohoCrmService) {}

  async submit(dto: CreateLeadDto): Promise<void> {
    // Honeypot: real users never see/fill `website`. A non-empty value means a
    // bot auto-filled the form, so discard it silently (the controller still
    // returns 200 so the bot can't distinguish a drop from a success).
    if (typeof dto.website === 'string' && dto.website.length > 0) {
      this.logger.debug('Lead honeypot tripped; ignoring submission');
      return;
    }

    this.logger.log(
      'Lead received from ' +
        dto.email +
        (dto.topic ? ' (topic=' + dto.topic + ')' : ''),
    );

    await this.crm.createLead({
      name: dto.name,
      email: dto.email,
      company: dto.company,
      topic: dto.topic,
      message: dto.message,
    });
  }
}
