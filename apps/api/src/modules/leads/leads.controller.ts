import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { ApiSuccessResponse } from '@vewport/shared-types';

import { CreateLeadDto } from './dto/create-lead.dto';
import { LeadsService } from './leads.service';

/**
 * Public, unauthenticated contact-form intake. The marketing site's `/contact`
 * form POSTs here; the lead is forwarded to Zoho CRM EU when configured, else
 * silently no-ops (DARK by default). Always returns 200 with
 * `{ received: true }` — the caller never learns whether a CRM is wired up.
 */
@Controller('leads')
@ApiTags('Leads')
export class LeadsController {
  constructor(private readonly leadsService: LeadsService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Submit a contact-form lead (public, throttled)' })
  @ApiResponse({ status: 200, description: 'Lead accepted' })
  async create(
    @Body() dto: CreateLeadDto,
  ): Promise<ApiSuccessResponse<{ received: true }>> {
    await this.leadsService.submit(dto);
    return { success: true, data: { received: true } };
  }
}
