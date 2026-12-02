import { createHash, randomBytes } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type Redis from 'ioredis';
import { Repository } from 'typeorm';
import {
  ImportSource,
  type CanvaConnectionStatus,
  type CanvaDesignSummary,
  type CanvaImportResult,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import { SecretCipher } from '../../common/crypto/secret-cipher.service';
import { MediaService } from '../media/media.service';
import { CanvaConnection } from './entities/canva-connection.entity';

// Canva Connect endpoints (https://www.canva.dev/docs/connect/).
const CANVA_AUTHORIZE_URL = 'https://www.canva.com/api/oauth/authorize';
const CANVA_TOKEN_URL = 'https://api.canva.com/rest/v1/oauth/token';
const CANVA_API_BASE = 'https://api.canva.com/rest/v1';
const CANVA_SCOPES = 'design:meta:read design:content:read asset:read';
const OAUTH_STATE_TTL_S = 600;
const REQUEST_TIMEOUT_MS = 15_000;
const EXPORT_POLL_INTERVAL_MS = 1500;
const EXPORT_POLL_MAX_ATTEMPTS = 40; // ~60s

interface CanvaTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
}

interface CanvaDesignListResponse {
  items?: Array<{
    id: string;
    title?: string;
    thumbnail?: { url?: string };
    updated_at?: number;
  }>;
}

interface CanvaExportResponse {
  job?: {
    id: string;
    status: 'in_progress' | 'success' | 'failed';
    urls?: string[];
    error?: { message?: string };
  };
}

interface OAuthStatePayload {
  orgId: string;
  userId: string;
  verifier: string;
}

/**
 * P1a — Canva Connect bridge. ENV-GATED/dark: every network path is reachable
 * only when {@link isEnabled} (CLIENT_ID + CLIENT_SECRET present); otherwise the
 * controller short-circuits to a "not configured" state. OAuth is
 * authorization-code + PKCE; the per-org access/refresh tokens are stored
 * ENCRYPTED via {@link SecretCipher}. Importing a design exports it to PNG and
 * hands the URL to {@link MediaService.importFromUrl}, which keys the asset by
 * `(org, CANVA, designId)` so re-import overwrites in place.
 */
@Injectable()
export class CanvaService {
  private readonly logger = new Logger(CanvaService.name);

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly secretCipher: SecretCipher,
    @InjectRepository(CanvaConnection)
    private readonly connectionRepo: Repository<CanvaConnection>,
    private readonly media: MediaService,
  ) {}

  /** The bridge is usable only when both OAuth credentials are configured. */
  isEnabled(): boolean {
    return (
      Boolean(this.config.get('CANVA_CLIENT_ID', { infer: true })) &&
      Boolean(this.config.get('CANVA_CLIENT_SECRET', { infer: true })) &&
      this.secretCipher.isConfigured()
    );
  }

  async getStatus(orgId: string): Promise<CanvaConnectionStatus> {
    const enabled = this.isEnabled();
    if (!enabled) {
      return { enabled: false, connected: false };
    }
    const connection = await this.connectionRepo.findOne({
      where: { organizationId: orgId },
    });
    return {
      enabled: true,
      connected: Boolean(connection),
      connectedAt: connection?.createdAt.toISOString(),
      expiresAt: connection?.expiresAt?.toISOString() ?? null,
    };
  }

  /**
   * Build the Canva OAuth authorize URL + stash the PKCE verifier under the
   * one-time `state` in Redis (TTL 10 min) so the callback can complete the
   * exchange. Returns the URL the browser should be redirected to.
   */
  async buildAuthorizeUrl(orgId: string, userId: string): Promise<string> {
    this.assertEnabled();
    const verifier = base64Url(randomBytes(48));
    const challenge = base64Url(
      createHash('sha256').update(verifier).digest(),
    );
    const state = base64Url(randomBytes(24));
    const payload: OAuthStatePayload = { orgId, userId, verifier };
    await this.redis.set(
      this.stateKey(state),
      JSON.stringify(payload),
      'EX',
      OAUTH_STATE_TTL_S,
    );

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId(),
      redirect_uri: this.callbackUrl(),
      scope: CANVA_SCOPES,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    });
    return CANVA_AUTHORIZE_URL + '?' + params.toString();
  }

  /**
   * Complete the OAuth callback: validate `state`, exchange `code` + the stashed
   * PKCE verifier for tokens, and store the (encrypted) per-org connection.
   * Returns the orgId so the controller can redirect back to the app.
   */
  async handleCallback(code: string, state: string): Promise<{ orgId: string }> {
    this.assertEnabled();
    const raw = await this.redis.get(this.stateKey(state));
    if (!raw) {
      throw new BadRequestException('Canva OAuth state is invalid or expired');
    }
    await this.redis.del(this.stateKey(state));
    let payload: OAuthStatePayload;
    try {
      payload = JSON.parse(raw) as OAuthStatePayload;
    } catch {
      throw new BadRequestException('Canva OAuth state is corrupt');
    }

    const token = await this.exchangeCode(code, payload.verifier);
    await this.persistConnection(payload.orgId, payload.userId, token);
    this.logger.log('Canva connected for org ' + payload.orgId);
    return { orgId: payload.orgId };
  }

  async listDesigns(orgId: string): Promise<CanvaDesignSummary[]> {
    const accessToken = await this.getValidAccessToken(orgId);
    const body = await this.canvaGet<CanvaDesignListResponse>(
      CANVA_API_BASE + '/designs',
      accessToken,
    );
    return (body.items ?? []).map((d) => ({
      id: d.id,
      title: d.title ?? 'Untitled design',
      thumbnailUrl: d.thumbnail?.url ?? null,
      updatedAt: d.updated_at
        ? new Date(d.updated_at * 1000).toISOString()
        : undefined,
    }));
  }

  /**
   * Export a Canva design to PNG and import it into the media library. Keyed by
   * `(org, CANVA, designId)` so a repeat import updates the existing asset.
   */
  async importDesign(
    orgId: string,
    userId: string,
    designId: string,
    name?: string,
  ): Promise<CanvaImportResult> {
    const accessToken = await this.getValidAccessToken(orgId);

    // Was this design imported before? (drives the updated flag in the result)
    const existing = await this.media
      .findByImportRef(orgId, ImportSource.CANVA, designId)
      .catch(() => null);

    const exportUrl = await this.exportDesignToPng(accessToken, designId);
    const asset = await this.media.importFromUrl(orgId, userId, {
      url: exportUrl,
      name: name && name.trim().length > 0 ? name.trim() : 'Canva design',
      importSource: ImportSource.CANVA,
      importRef: designId,
      mimeType: 'image/png',
    });
    return {
      mediaId: asset.id,
      designId,
      updated: Boolean(existing),
    };
  }

  // ── Internals ──────────────────────────────────────────────────────────

  private async exportDesignToPng(
    accessToken: string,
    designId: string,
  ): Promise<string> {
    const created = await this.canvaPost<CanvaExportResponse>(
      CANVA_API_BASE + '/exports',
      accessToken,
      { design_id: designId, format: { type: 'png' } },
    );
    const jobId = created.job?.id;
    if (!jobId) {
      throw new BadGatewayException('Canva did not return an export job id');
    }

    for (let attempt = 0; attempt < EXPORT_POLL_MAX_ATTEMPTS; attempt += 1) {
      const polled = await this.canvaGet<CanvaExportResponse>(
        CANVA_API_BASE + '/exports/' + jobId,
        accessToken,
      );
      const job = polled.job;
      if (job?.status === 'success') {
        const url = job.urls?.[0];
        if (!url) {
          throw new BadGatewayException('Canva export finished with no URL');
        }
        return url;
      }
      if (job?.status === 'failed') {
        throw new BadGatewayException(
          'Canva export failed: ' + (job.error?.message ?? 'unknown error'),
        );
      }
      await delay(EXPORT_POLL_INTERVAL_MS);
    }
    throw new BadGatewayException('Canva export timed out');
  }

  private async exchangeCode(
    code: string,
    verifier: string,
  ): Promise<CanvaTokenResponse> {
    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: this.clientId(),
      client_secret: this.clientSecret(),
      redirect_uri: this.callbackUrl(),
    });
    return this.tokenRequest(params);
  }

  private async getValidAccessToken(orgId: string): Promise<string> {
    const connection = await this.connectionRepo.findOne({
      where: { organizationId: orgId },
    });
    if (!connection) {
      throw new ConflictException(
        'Canva is not connected for this organization — connect it first',
      );
    }
    const notExpired =
      connection.expiresAt && connection.expiresAt.getTime() - Date.now() > 60_000;
    if (notExpired) {
      return this.secretCipher.decrypt(connection.accessTokenCiphertext);
    }
    // Refresh.
    if (!connection.refreshTokenCiphertext) {
      throw new ConflictException(
        'Canva access expired and no refresh token is stored — reconnect Canva',
      );
    }
    const refreshToken = this.secretCipher.decrypt(
      connection.refreshTokenCiphertext,
    );
    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.clientId(),
      client_secret: this.clientSecret(),
    });
    const token = await this.tokenRequest(params);
    await this.persistConnection(
      orgId,
      connection.connectedByUserId,
      token,
    );
    return token.access_token;
  }

  private async persistConnection(
    orgId: string,
    userId: string | null,
    token: CanvaTokenResponse,
  ): Promise<void> {
    const existing = await this.connectionRepo.findOne({
      where: { organizationId: orgId },
    });
    const row =
      existing ??
      this.connectionRepo.create({ organizationId: orgId });
    row.connectedByUserId = userId;
    row.accessTokenCiphertext = this.secretCipher.encrypt(token.access_token);
    row.tokenHint = this.secretCipher.mask(token.access_token);
    if (token.refresh_token) {
      row.refreshTokenCiphertext = this.secretCipher.encrypt(token.refresh_token);
    }
    row.expiresAt = token.expires_in
      ? new Date(Date.now() + token.expires_in * 1000)
      : null;
    row.scope = token.scope ?? CANVA_SCOPES;
    await this.connectionRepo.save(row);
  }

  private async tokenRequest(
    params: URLSearchParams,
  ): Promise<CanvaTokenResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(CANVA_TOKEN_URL, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: params.toString(),
      });
      if (!res.ok) {
        throw new BadGatewayException(
          'Canva token endpoint responded ' + res.status,
        );
      }
      return (await res.json()) as CanvaTokenResponse;
    } catch (error: unknown) {
      if (error instanceof BadGatewayException) throw error;
      if ((error as { name?: string }).name === 'AbortError') {
        throw new BadGatewayException('Canva token request timed out');
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new BadGatewayException('Canva token request failed: ' + message);
    } finally {
      clearTimeout(timer);
    }
  }

  private async canvaGet<T>(url: string, accessToken: string): Promise<T> {
    return this.canvaRequest<T>('GET', url, accessToken);
  }

  private async canvaPost<T>(
    url: string,
    accessToken: string,
    body: unknown,
  ): Promise<T> {
    return this.canvaRequest<T>('POST', url, accessToken, body);
  }

  private async canvaRequest<T>(
    method: 'GET' | 'POST',
    url: string,
    accessToken: string,
    body?: unknown,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method,
        signal: controller.signal,
        headers: {
          Authorization: 'Bearer ' + accessToken,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) {
        throw new BadGatewayException(
          'Canva API ' + method + ' ' + url + ' responded ' + res.status,
        );
      }
      return (await res.json()) as T;
    } catch (error: unknown) {
      if (error instanceof BadGatewayException) throw error;
      if ((error as { name?: string }).name === 'AbortError') {
        throw new BadGatewayException('Canva API request timed out');
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new BadGatewayException('Canva API request failed: ' + message);
    } finally {
      clearTimeout(timer);
    }
  }

  private assertEnabled(): void {
    if (!this.isEnabled()) {
      throw new BadRequestException({
        code: 'CANVA_NOT_CONFIGURED',
        message:
          'The Canva integration is not configured on this server (missing Canva Connect credentials).',
      });
    }
  }

  private clientId(): string {
    return this.config.get('CANVA_CLIENT_ID', { infer: true }) ?? '';
  }

  private clientSecret(): string {
    return this.config.get('CANVA_CLIENT_SECRET', { infer: true }) ?? '';
  }

  private callbackUrl(): string {
    const explicit = this.config.get('CANVA_CALLBACK_URL', { infer: true });
    if (explicit) return explicit;
    const apiUrl = this.config.get('API_URL', { infer: true });
    return apiUrl.replace(/\/+$/, '') + '/v1/canva/callback';
  }

  private stateKey(state: string): string {
    return 'canva:oauth:state:' + state;
  }
}

function base64Url(buffer: Buffer): string {
  return buffer
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
