import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  ApiSuccessResponse,
  EmailPreferenceState,
} from '@vewport/shared-types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { EmailPreferencesService } from './email-preferences.service';
import { UnsubscribeService, UNSUB_ALL } from './unsubscribe.service';
import { UpdateEmailPreferencesDto } from './dto/update-email-preferences.dto';

/**
 * Email preference center + one-click unsubscribe.
 *
 *  - GET/PATCH `/v1/me/email-preferences` — the in-app center (auth required).
 *  - GET/POST `/v1/unsubscribe?u&c&sig` — PUBLIC, HMAC-signed, no login. Backs
 *    the `List-Unsubscribe` header so Gmail/Apple "Unsubscribe" works in one
 *    click (RFC 8058). The GET renders a tiny confirmation page; the POST is the
 *    one-click form target.
 */
@ApiTags('Email preferences')
@Controller()
export class EmailPreferencesController {
  constructor(
    private readonly prefs: EmailPreferencesService,
    private readonly unsub: UnsubscribeService,
  ) {}

  @Get('me/email-preferences')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get the current user email preferences' })
  async get(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<EmailPreferenceState>> {
    const state = await this.prefs.getState(user.id);
    return { success: true, data: state };
  }

  @Patch('me/email-preferences')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Update email preferences (categories / pause / unsubscribe)' })
  async patch(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateEmailPreferencesDto,
  ): Promise<ApiSuccessResponse<EmailPreferenceState>> {
    const state = await this.prefs.update(user.id, dto);
    return { success: true, data: state };
  }

  @Get('unsubscribe')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @ApiOperation({ summary: 'One-click unsubscribe (public, HMAC-signed)' })
  async unsubscribeGet(
    @Query('u') userId: string,
    @Query('c') category: string,
    @Query('sig') signature: string,
  ): Promise<string> {
    await this.applyVerified(userId, category, signature);
    return this.confirmationPage();
  }

  @Post('unsubscribe')
  @HttpCode(200)
  @ApiOperation({ summary: 'One-click unsubscribe POST target (RFC 8058)' })
  async unsubscribePost(
    @Query('u') userId: string,
    @Query('c') category: string,
    @Query('sig') signature: string,
  ): Promise<{ unsubscribed: true }> {
    await this.applyVerified(userId, category, signature);
    return { unsubscribed: true };
  }

  private async applyVerified(
    userId: string,
    category: string | undefined,
    signature: string | undefined,
  ): Promise<void> {
    const cat = category && category.length > 0 ? category : UNSUB_ALL;
    if (!userId || !signature || !this.unsub.verify(userId, cat, signature)) {
      throw new BadRequestException('Invalid or expired unsubscribe link');
    }
    await this.prefs.applyUnsubscribe(userId, cat);
  }

  private confirmationPage(): string {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Unsubscribed · Vewport</title></head>
<body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;background:#f4f6fb;color:#1a2230;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;">
<div style="max-width:420px;background:#fff;border:1px solid #e6eaf2;border-radius:12px;padding:32px;text-align:center;">
<div style="width:32px;height:32px;border-radius:8px;background:#265fe0;color:#fff;font-weight:700;line-height:32px;margin:0 auto 16px;">V</div>
<h1 style="font-size:20px;margin:0 0 8px;">You're unsubscribed</h1>
<p style="margin:0;color:#5a6577;font-size:14px;line-height:1.6;">You won't receive marketing email from Vewport anymore. You'll still get essential account messages. You can change this any time in your dashboard settings.</p>
</div></body></html>`;
  }
}
