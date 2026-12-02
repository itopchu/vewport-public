import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { EnvConfig } from '../../config/app.config';

/**
 * Leads → CRM integration seam (Zoho CRM EU).
 *
 * `LeadsService.submit()` calls `ZohoCrmService.createLead(lead)` after a
 * contact-form submission clears the honeypot. The form must keep working
 * whether or not a CRM is configured, so this service is DARK by default:
 *
 *   - `CRM_PROVIDER=none` (default) → `NoopCrmProvider` (logs-and-skips).
 *   - `CRM_PROVIDER=zoho`           → `ZohoCrmProvider` (POSTs to Zoho CRM EU).
 *
 * The Zoho provider uses Node 20's built-in `fetch`. If any required Zoho
 * credential is missing it logs a `warn` and returns successfully — lead
 * forwarding is best-effort. Real HTTP failures (non-2xx token / create) throw,
 * but the outer `ZohoCrmService.createLead()` swallows + logs every error so a
 * misconfigured or down CRM never breaks the public `POST /v1/leads` request.
 *
 * See `docs/deploy/ZOHO_SETUP.md` for operator setup (OAuth self-client +
 * refresh token).
 */
export interface LeadInput {
  name: string;
  email: string;
  company?: string;
  topic?: string;
  message: string;
}

export interface CrmProvider {
  createLead(lead: LeadInput): Promise<void>;
  readonly providerName: string;
}

/**
 * Shape of the Zoho OAuth token response we consume. Zoho returns more fields
 * (`api_domain`, `token_type`, …) but we only read these two.
 */
interface ZohoTokenResponse {
  access_token: string;
  expires_in: number;
}

@Injectable()
export class ZohoCrmService implements CrmProvider {
  private readonly logger = new Logger(ZohoCrmService.name);
  private readonly inner: CrmProvider;
  readonly providerName: string;

  constructor(config: ConfigService<EnvConfig, true>) {
    const raw = config.get('CRM_PROVIDER', { infer: true });
    const provider = (raw ?? 'none').toLowerCase();
    switch (provider) {
      case 'zoho':
        this.inner = new ZohoCrmProvider(config);
        break;
      case 'none':
      default:
        this.inner = new NoopCrmProvider();
        break;
    }
    this.providerName = this.inner.providerName;
    this.logger.log('CRM provider = ' + this.providerName);
  }

  async createLead(lead: LeadInput): Promise<void> {
    try {
      await this.inner.createLead(lead);
    } catch (error: unknown) {
      const e = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('CRM lead create failed for ' + lead.email + ': ' + e.message);
    }
  }
}

export class NoopCrmProvider implements CrmProvider {
  readonly providerName = 'none';
  private readonly logger = new Logger(NoopCrmProvider.name);

  async createLead(lead: LeadInput): Promise<void> {
    this.logger.debug('CRM lead skipped (provider=none) email=' + lead.email);
  }
}

export class ZohoCrmProvider implements CrmProvider {
  readonly providerName = 'zoho';
  private readonly logger = new Logger(ZohoCrmProvider.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly refreshToken: string;
  private readonly accountsHost: string;
  private readonly apiHost: string;

  /**
   * Cached OAuth access token. Zoho access tokens are short-lived (~1h), so we
   * mint one from the refresh token and reuse it until it expires, refreshing
   * only when `accessToken` is null or `accessTokenExpiresAt` has passed.
   */
  private accessToken: string | null = null;
  private accessTokenExpiresAt = 0;

  /** Seconds shaved off the reported lifetime so we never use a token mid-expiry. */
  private static readonly EXPIRY_SAFETY_MARGIN_SEC = 60;

  constructor(config: ConfigService<EnvConfig, true>) {
    this.clientId = config.get('ZOHO_CRM_CLIENT_ID', { infer: true }) ?? '';
    this.clientSecret = config.get('ZOHO_CRM_CLIENT_SECRET', { infer: true }) ?? '';
    this.refreshToken = config.get('ZOHO_CRM_REFRESH_TOKEN', { infer: true }) ?? '';
    this.accountsHost =
      config.get('ZOHO_CRM_ACCOUNTS_HOST', { infer: true }) ?? 'https://accounts.zoho.eu';
    this.apiHost =
      config.get('ZOHO_CRM_API_HOST', { infer: true }) ?? 'https://www.zohoapis.eu';
  }

  async createLead(lead: LeadInput): Promise<void> {
    if (
      this.clientId.length === 0 ||
      this.clientSecret.length === 0 ||
      this.refreshToken.length === 0
    ) {
      this.logger.warn(
        'Zoho CRM lead skipped: missing client id/secret/refresh token',
      );
      return;
    }

    const token = await this.getAccessToken();
    const company =
      lead.company && lead.company.length > 0 ? lead.company : '—';
    const leadSource = 'Website' + (lead.topic ? ' / ' + lead.topic : '');

    const res = await fetch(this.apiHost + '/crm/v3/Leads', {
      method: 'POST',
      headers: {
        Authorization: 'Zoho-oauthtoken ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        data: [
          {
            Last_Name: lead.name,
            Email: lead.email,
            Company: company,
            Description: lead.message,
            Lead_Source: leadSource,
          },
        ],
      }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const message =
        'Zoho CRM create lead failed: ' + String(res.status) + ' ' + text;
      this.logger.error(message);
      throw new Error(message);
    }

    this.logger.log('Zoho CRM lead created for ' + lead.email);
  }

  /**
   * Returns a valid access token, minting a fresh one from the refresh token
   * only when the cached token is absent or expired (with a safety margin).
   */
  private async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.accessToken !== null && now < this.accessTokenExpiresAt) {
      return this.accessToken;
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: this.refreshToken,
    });

    const res = await fetch(this.accountsHost + '/oauth/v2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const message =
        'Zoho CRM token refresh failed: ' + String(res.status) + ' ' + text;
      this.logger.error(message);
      throw new Error(message);
    }

    const parsed = (await res.json()) as ZohoTokenResponse;
    this.accessToken = parsed.access_token;
    this.accessTokenExpiresAt =
      now +
      (parsed.expires_in - ZohoCrmProvider.EXPIRY_SAFETY_MARGIN_SEC) * 1000;
    return this.accessToken;
  }
}
