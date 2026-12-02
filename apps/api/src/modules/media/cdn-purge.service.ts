import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { EnvConfig } from '../../config/app.config';
import { MediaTokenService } from './services/media-token.service';

/**
 * Session 6.3 / Track C — CDN purge integration seam.
 * Session 6.8 / Track C — real Cloudflare + Bunny `fetch` implementations.
 * Stabilization 3.3 — purge EVERY public URL form of a key, not just one.
 *
 * `MediaService.remove()` calls `CdnPurgeService.purge(objectKey)` after a
 * successful S3 delete (and `BlobGcSweepService` does the same for every
 * reclaimed blob key, including the pre-authored `-token.m3u8` manifest
 * twins) so the edge cache doesn't keep serving the gone-from-origin object
 * for up to the cache TTL.
 *
 * ONE KEY, TWO EDGE URLS: the outer service computes every ABSOLUTE URL
 * form a key is publicly served under and hands the full set to the
 * provider —
 *
 *   - `https://<CDN_ZONE_DOMAIN>/<key>`         (historical direct form)
 *   - `MediaTokenService.tokenUrl(key)`          (token-gateway form,
 *     `…/m/<token>/<key>`, only when `MEDIA_DELIVERY=token` is enabled)
 *
 * The token form is the load-bearing one: the media-gateway serves `/m/`
 * with `Cache-Control: public, max-age=31536000, immutable`, so a purge
 * that misses it leaves deleted content streamable from the edge for up to
 * a YEAR. Purging by the exact `tokenUrl` output keeps the purge in
 * lockstep with the URL players actually fetched.
 *
 * The outer `CdnPurgeService` dispatches on the `CDN_PROVIDER` env var to
 * one of three inner implementations:
 *
 *   - `none`       → `NoopCdnPurge`        (default; logs-and-skips)
 *   - `cloudflare` → `CloudflareCdnPurge`  (POSTs to api.cloudflare.com)
 *   - `bunny`      → `BunnyCdnPurge`       (POSTs to api.bunny.net)
 *
 * Each provider uses Node 20's built-in `fetch`. If any required credential
 * is missing the provider logs a `warn` and returns successfully — purge is
 * best-effort. Real HTTP failures (4xx / 5xx) throw, but the outer
 * `CdnPurgeService.purge()` swallows + logs every error so a misconfigured
 * CDN never breaks `MediaService.remove()`.
 *
 * See `DEPLOYMENT.md → Edge caching / CDN` for operator setup.
 */
export interface CdnPurgeProvider {
  /**
   * Purge a batch of ABSOLUTE URLs — all public forms of ONE object key —
   * from the edge. `objectKey` is context for logs/errors only.
   */
  purgeUrls(urls: readonly string[], objectKey: string, signal?: AbortSignal): Promise<void>;
  readonly providerName: string;
}

@Injectable()
export class CdnPurgeService {
  private readonly logger = new Logger(CdnPurgeService.name);
  private readonly inner: CdnPurgeProvider;
  private readonly zoneDomain: string;
  readonly providerName: string;
  private readonly configured: boolean;

  constructor(
    config: ConfigService<EnvConfig, true>,
    private readonly mediaToken: MediaTokenService,
  ) {
    const raw = config.get('CDN_PROVIDER', { infer: true });
    const provider = (raw ?? 'none').toLowerCase();
    switch (provider) {
      case 'cloudflare':
        this.inner = new CloudflareCdnPurge(config);
        break;
      case 'bunny':
        this.inner = new BunnyCdnPurge(config);
        break;
      case 'none':
      default:
        this.inner = new NoopCdnPurge();
        break;
    }
    this.zoneDomain = config.get('CDN_ZONE_DOMAIN', { infer: true }) ?? '';
    this.providerName = this.inner.providerName;
    this.configured = (provider === 'none' && config.get('CDN_CACHE_DISABLED', { infer: true }) === true) ||
      (provider === 'cloudflare' && Boolean(config.get('CDN_CLOUDFLARE_ZONE_ID', { infer: true })) &&
        Boolean(config.get('CDN_CLOUDFLARE_API_TOKEN', { infer: true }))) ||
      (provider === 'bunny' && Boolean(config.get('CDN_BUNNY_API_KEY', { infer: true })));
    this.logger.log('CDN purge provider = ' + this.providerName);
  }

  async purge(objectKey: string): Promise<void> {
    try {
      await this.inner.purgeUrls(this.urlFormsFor(objectKey), objectKey);
    } catch (error: unknown) {
      const e = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('CDN purge failed for ' + objectKey + ': ' + e.message);
    }
  }

  /** Durable cleanup must observe provider failure instead of acknowledging a skipped purge. */
  async purgeRequired(objectKey: string, signal?: AbortSignal): Promise<void> {
    const urls = this.urlFormsFor(objectKey);
    if (!this.configured || (this.providerName !== 'none' && urls.length === 0)) {
      throw new Error('CDN cleanup is not configured; retaining the cleanup job');
    }
    // `none` is the operator's explicit no-CDN profile, not a purge provider acknowledgement.
    await this.inner.purgeUrls(urls, objectKey, signal);
  }

  /**
   * Every absolute URL form `objectKey` is (or was) publicly served under.
   * Token mode appends the exact `MediaTokenService.tokenUrl` output — the
   * `/m/<token>/<key>` capability form the edge caches for a year — after
   * the historical `https://<zone>/<key>` direct form (de-duped in case the
   * two hosts coincide on a non-token path, which they never do in
   * practice: the token form always carries the `/m/` segment).
   */
  private urlFormsFor(objectKey: string): string[] {
    const forms: string[] = [];
    if (this.zoneDomain.length > 0) {
      forms.push('https://' + this.zoneDomain + '/' + objectKey);
    }
    if (this.mediaToken.isEnabled()) {
      const tokenUrl = this.mediaToken.tokenUrl(objectKey);
      if (!forms.includes(tokenUrl)) forms.push(tokenUrl);
    }
    return forms;
  }
}

export class NoopCdnPurge implements CdnPurgeProvider {
  readonly providerName = 'none';
  private readonly logger = new Logger(NoopCdnPurge.name);
  async purgeUrls(urls: readonly string[], objectKey: string): Promise<void> {
    this.logger.debug(
      'purge skipped (provider=none) objectKey=' +
        objectKey +
        ' urls=' +
        String(urls.length),
    );
  }
}

export class CloudflareCdnPurge implements CdnPurgeProvider {
  readonly providerName = 'cloudflare';
  private readonly logger = new Logger(CloudflareCdnPurge.name);
  private readonly zoneId: string;
  private readonly apiToken: string;

  constructor(config: ConfigService<EnvConfig, true>) {
    this.zoneId = config.get('CDN_CLOUDFLARE_ZONE_ID', { infer: true }) ?? '';
    this.apiToken = config.get('CDN_CLOUDFLARE_API_TOKEN', { infer: true }) ?? '';
  }

  async purgeUrls(urls: readonly string[], objectKey: string, signal?: AbortSignal): Promise<void> {
    if (this.zoneId.length === 0 || this.apiToken.length === 0) {
      this.logger.warn(
        'Cloudflare purge skipped: missing zone/token (key=' + objectKey + ')',
      );
      return;
    }
    if (urls.length === 0) {
      this.logger.warn(
        'Cloudflare purge skipped: no purgeable URL forms — set CDN_ZONE_DOMAIN (key=' +
          objectKey +
          ')',
      );
      return;
    }
    // One API call purges every form of the key (Cloudflare accepts a batch).
    const res = await fetch(
      'https://api.cloudflare.com/client/v4/zones/' + this.zoneId + '/purge_cache',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + this.apiToken,
          'Content-Type': 'application/json',
        },
        signal,
        body: JSON.stringify({ files: [...urls] }),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const message =
        'Cloudflare purge ' + objectKey + ' failed: ' + String(res.status) + ' ' + text;
      this.logger.error(message);
      throw new Error(message);
    }
    const payload: unknown = await res.json();
    if (!payload || typeof payload !== 'object' || !('success' in payload) || payload.success !== true) {
      throw new Error('Cloudflare did not acknowledge the cache purge');
    }
    this.logger.log(
      'Cloudflare purge accepted: ' + objectKey + ' (' + String(urls.length) + ' url form(s))',
    );
  }
}

export class BunnyCdnPurge implements CdnPurgeProvider {
  readonly providerName = 'bunny';
  private readonly logger = new Logger(BunnyCdnPurge.name);
  private readonly apiKey: string;

  constructor(config: ConfigService<EnvConfig, true>) {
    this.apiKey = config.get('CDN_BUNNY_API_KEY', { infer: true }) ?? '';
  }

  async purgeUrls(urls: readonly string[], objectKey: string, signal?: AbortSignal): Promise<void> {
    if (this.apiKey.length === 0) {
      this.logger.warn('Bunny purge skipped: missing apiKey (key=' + objectKey + ')');
      return;
    }
    if (urls.length === 0) {
      this.logger.warn(
        'Bunny purge skipped: no purgeable URL forms — set CDN_ZONE_DOMAIN (key=' +
          objectKey +
          ')',
      );
      return;
    }
    // Bunny's purge API is one URL per request — attempt EVERY form before
    // surfacing a failure, so one failed form never leaves the other cached.
    const failures: string[] = [];
    for (const url of urls) {
      const res = await fetch(
        'https://api.bunny.net/purge?async=true&url=' + encodeURIComponent(url),
        {
          method: 'POST',
          headers: { AccessKey: this.apiKey },
          signal,
        },
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        failures.push(url + ' → ' + String(res.status) + ' ' + text);
      }
    }
    if (failures.length > 0) {
      const message =
        'Bunny purge ' + objectKey + ' failed: ' + failures.join('; ');
      this.logger.error(message);
      throw new Error(message);
    }
    this.logger.log(
      'Bunny purge ok: ' + objectKey + ' (' + String(urls.length) + ' url form(s))',
    );
  }
}
