import { Injectable, Logger } from '@nestjs/common';
import {
  StreamAuthType,
  type ResolvedStreamAuth,
} from '@vewport/shared-types';
import { SecretCipher } from '../../../common/crypto/secret-cipher.service';
import type { StreamConnection } from '../entities/stream-connection.entity';
import { PLAYER_MEDIA_SIGN_TTL_SECONDS } from './player-payload-signer.service';
import { isPublicUrl } from '../../widgets/util/is-public-url';
import { assertHostResolvesPublic } from '../../../common/net/assert-host-resolves-public';

/**
 * Result of resolving a stream's auth: the player-facing `auth` payload plus
 * an optional `urlOverride` (the SIGNED_URL arm mints a short-lived URL that
 * replaces the placement's `content.url`). The caller substitutes the
 * override into the resolved content BEFORE the payload signer runs.
 */
export interface StreamAuthResolution {
  auth: ResolvedStreamAuth;
  /** When present, replaces the stream URL the player fetches (SIGNED_URL). */
  urlOverride: string | null;
}

/**
 * Lifetime of a minted signed stream URL.
 *
 * This MUST stay comfortably above the player's config-refresh cadence,
 * otherwise an HLS stream 403s mid-playback: the player re-fetches its
 * config (and so re-mints this signed URL) every 6h, but a too-short TTL
 * lets the override expire long before that next refresh. The original
 * 5-minute value did exactly that — streams died ~5 min in.
 *
 * We pin it to the same window the player media-URL signer uses
 * ({@link PLAYER_MEDIA_SIGN_TTL_SECONDS}). The composition resolve re-runs
 * on every 6h player refresh, so the override is always re-minted with at
 * least half its life remaining — it can never reach expiry while a screen
 * is sitting on a single livestream. Keeping the two TTLs identical means
 * there is one place to reason about the player URL-freshness budget.
 */
const DEFAULT_SIGNED_URL_TTL_SECONDS = PLAYER_MEDIA_SIGN_TTL_SECONDS;

/** Hard cap on the body we read back from a customer mint endpoint. */
const REFRESH_RESPONSE_MAX_BYTES = 64 * 1024;
/** Outbound timeout for the server-side mint call. */
const REFRESH_TIMEOUT_MS = 5_000;

/**
 * Server-side ONLY. Decrypts a stream connection's secret and produces the
 * minimal {@link ResolvedStreamAuth} the player needs.
 *
 *   - none       → `{mode:'none'}`.
 *   - basic      → `{mode:'headers', headers:{Authorization:'Basic '+b64(user:pass)}, withCredentials:true}`.
 *   - bearer     → `{mode:'headers', headers:{Authorization:'Bearer '+token}, withCredentials:false}`.
 *   - header     → `{mode:'headers', headers:{[headerName]: token}, withCredentials:false}`.
 *   - signedUrl  → mint a short-lived URL and return `{mode:'signedUrl', expiresAt}`
 *                  + a `urlOverride`. See {@link resolveSignedUrl} for exactly
 *                  what — if anything — reaches the device.
 *
 * SECRET DISCLOSURE — be precise, because the doc here used to over-claim:
 * Vewport plays streams in a *browser* `<video>`/hls.js, so for the header
 * modes (basic/bearer/header) the credential is HANDED TO THE PLAYER by
 * necessity — the device is what performs the authenticated upstream fetch.
 * That is inherent to client-side playback, not a leak. The only mode that can
 * keep the secret fully server-side is SIGNED_URL *with a `refreshEndpoint`*
 * (Vewport mints the URL server-side and ships only the result); the
 * `refreshEndpoint`-less SIGNED_URL path is the token-in-URL CDN pattern, where
 * the token is meant to live in the URL the browser fetches.
 *
 * Failure isolation: any decrypt/mint error degrades to `{mode:'none'}` with a
 * null override and a non-revealing warn log — the stream still attempts to play
 * (unauthenticated) rather than failing the whole composition resolve. COOKIE is
 * rejected at the DTO/service write layer, so it never reaches here.
 */
@Injectable()
export class StreamAuthResolver {
  private readonly logger = new Logger(StreamAuthResolver.name);

  constructor(private readonly cipher: SecretCipher) {}

  /**
   * Resolve `connection` against `streamUrl` (the asset's stored externalUrl).
   * `connection` is null for a STREAM asset with no saved connection ⇒ `none`.
   * Async because the SIGNED_URL + `refreshEndpoint` arm performs a guarded
   * server-side mint call.
   */
  async resolve(
    connection: StreamConnection | null,
    streamUrl: string,
  ): Promise<StreamAuthResolution> {
    if (!connection || connection.authType === StreamAuthType.NONE) {
      return { auth: { mode: 'none' }, urlOverride: null };
    }

    // Decrypt the secret once (when one is stored). Any failure → degrade to
    // unauthenticated rather than throwing inside the player resolve path.
    let secret: string | null = null;
    if (connection.secretCiphertext && connection.secretCiphertext.length > 0) {
      try {
        secret = this.cipher.decrypt(connection.secretCiphertext);
      } catch {
        // SecretCipher already logged a non-revealing reason.
        this.logger.warn(
          'Stream connection ' +
            connection.id +
            ' secret could not be decrypted — resolving as unauthenticated',
        );
        return { auth: { mode: 'none' }, urlOverride: null };
      }
    }

    switch (connection.authType) {
      case StreamAuthType.BASIC: {
        const user = connection.username ?? '';
        const pass = secret ?? '';
        const token = Buffer.from(user + ':' + pass, 'utf8').toString('base64');
        return {
          auth: {
            mode: 'headers',
            headers: { Authorization: 'Basic ' + token },
            withCredentials: true,
          },
          urlOverride: null,
        };
      }
      case StreamAuthType.BEARER: {
        if (!secret) return { auth: { mode: 'none' }, urlOverride: null };
        return {
          auth: {
            mode: 'headers',
            headers: { Authorization: 'Bearer ' + secret },
            withCredentials: false,
          },
          urlOverride: null,
        };
      }
      case StreamAuthType.HEADER: {
        const name = connection.headerName;
        if (!name || !secret) {
          return { auth: { mode: 'none' }, urlOverride: null };
        }
        return {
          auth: {
            mode: 'headers',
            headers: { [name]: secret },
            withCredentials: false,
          },
          urlOverride: null,
        };
      }
      case StreamAuthType.SIGNED_URL: {
        return this.resolveSignedUrl(connection, streamUrl, secret);
      }
      default: {
        // COOKIE (reserved/rejected at write time) or any future arm.
        this.logger.warn(
          'Stream connection ' +
            connection.id +
            ' has unsupported authType ' +
            String(connection.authType) +
            ' — resolving as unauthenticated',
        );
        return { auth: { mode: 'none' }, urlOverride: null };
      }
    }
  }

  /**
   * Produce the SIGNED_URL override. Two distinct paths:
   *
   *   - `refreshEndpoint` SET → Vewport calls the operator's mint endpoint
   *     SERVER-SIDE and ships only the URL it returns. The secret authenticates
   *     Vewport to that endpoint via an `Authorization: Bearer` header (a
   *     server-to-server hop) and is NEVER placed in a URL or sent to the
   *     device. This is the secure path and the documented behaviour of the
   *     `refreshEndpoint` field. The mint call is SSRF-guarded, timeout-bounded,
   *     size-capped, and does not follow redirects.
   *
   *   - `refreshEndpoint` UNSET → the token-in-URL CDN pattern (AWS CloudFront /
   *     Akamai style): the stored secret IS the URL token, so it is appended to
   *     the stream URL as `?key=<token>&exp=<unix>`. The browser must carry that
   *     token to fetch the stream, so it necessarily reaches the device — this
   *     is by design for that pattern, not a leak.
   *
   * Any failure (bad/unsafe refresh endpoint, network error, unparseable
   * response) degrades to `{mode:'none', urlOverride:null}` so the stream falls
   * back to an unauthenticated attempt rather than breaking the resolve.
   */
  private async resolveSignedUrl(
    connection: StreamConnection,
    streamUrl: string,
    secret: string | null,
  ): Promise<StreamAuthResolution> {
    const ttl = DEFAULT_SIGNED_URL_TTL_SECONDS;
    const expiresAtMs = Date.now() + ttl * 1000;
    const expiresAt = new Date(expiresAtMs).toISOString();
    const expSeconds = Math.floor(expiresAtMs / 1000);

    if (connection.refreshEndpoint && connection.refreshEndpoint.length > 0) {
      const minted = await this.mintViaRefreshEndpoint(
        connection,
        connection.refreshEndpoint,
        secret,
        expSeconds,
      );
      if (!minted) {
        return { auth: { mode: 'none' }, urlOverride: null };
      }
      return { auth: { mode: 'signedUrl', expiresAt }, urlOverride: minted };
    }

    // Token-in-URL CDN pattern: the secret is the URL token, by design.
    try {
      const u = new URL(streamUrl);
      if (secret) {
        u.searchParams.set('key', secret);
      }
      u.searchParams.set('exp', String(expSeconds));
      return {
        auth: { mode: 'signedUrl', expiresAt },
        urlOverride: u.toString(),
      };
    } catch {
      this.logger.warn(
        'Stream connection ' +
          connection.id +
          ' signed-url base could not be parsed — using the stored URL unsigned',
      );
      return { auth: { mode: 'none' }, urlOverride: null };
    }
  }

  /**
   * Call the operator's mint endpoint server-side and return the signed media
   * URL it produces, or null on any failure. The secret goes out ONLY as an
   * `Authorization: Bearer` header (never in the URL, never to the device).
   *
   * Contract: `GET <refreshEndpoint>?exp=<unix>` (+ `Authorization: Bearer
   * <secret>` when a secret is stored). Respond 2xx with the signed URL as JSON
   * (`{"url":...}` / `{"signedUrl":...}` / `{"data":{"url"|"signedUrl":...}}`)
   * or as a bare text/plain URL. Redirects are NOT followed (a 3xx is treated as
   * a failure) so the endpoint cannot bounce the call onto an internal host.
   */
  private async mintViaRefreshEndpoint(
    connection: StreamConnection,
    refreshEndpoint: string,
    secret: string | null,
    expSeconds: number,
  ): Promise<string | null> {
    // SSRF: the refresh endpoint is fetched by the API, so gate it the same way
    // as every other server-side fetch (static allow-list + DNS resolution).
    if (!isPublicUrl(refreshEndpoint)) {
      this.logger.warn(
        'Stream connection ' +
          connection.id +
          ' refresh endpoint is not a public http(s) URL — resolving unauthenticated',
      );
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);
    try {
      await assertHostResolvesPublic(refreshEndpoint);

      const url = new URL(refreshEndpoint);
      url.searchParams.set('exp', String(expSeconds));

      const headers: Record<string, string> = {
        Accept: 'application/json, text/plain',
      };
      if (secret) {
        headers.Authorization = 'Bearer ' + secret;
      }

      const res = await fetch(url.toString(), {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        this.logger.warn(
          'Stream connection ' +
            connection.id +
            ' mint endpoint responded ' +
            res.status +
            ' — resolving unauthenticated',
        );
        return null;
      }

      const body = await readCappedText(res, REFRESH_RESPONSE_MAX_BYTES);
      const minted = extractMintedUrl(body);
      if (!minted) {
        this.logger.warn(
          'Stream connection ' +
            connection.id +
            ' mint endpoint returned no usable URL — resolving unauthenticated',
        );
        return null;
      }
      return minted;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      // Never log the secret or response body — only the connection id + reason.
      this.logger.warn(
        'Stream connection ' +
          connection.id +
          ' mint call failed (' +
          err.message +
          ') — resolving unauthenticated',
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Read a fetch response body as text, aborting once the byte cap is exceeded. */
async function readCappedText(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) {
    const text = await res.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('mint response exceeded ' + maxBytes + ' bytes');
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

/**
 * Pull a signed media URL out of a mint-endpoint response — JSON shapes first,
 * then a bare text URL. Returns null unless the result is an absolute http(s)
 * URL (no scheme is validated for privateness: the minted URL is what the
 * PLAYER fetches, and a venue-LAN stream is a legitimate signage target).
 */
function extractMintedUrl(body: string): string | null {
  const trimmed = body.trim();
  if (trimmed.length === 0) return null;

  let candidate: string | null = null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      candidate = pickUrlField(parsed);
    } catch {
      candidate = null;
    }
  }
  if (!candidate) {
    candidate = trimmed;
  }

  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

function pickUrlField(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  const direct = obj.url ?? obj.signedUrl;
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const data = obj.data;
  if (data && typeof data === 'object') {
    const nested = (data as Record<string, unknown>).url ?? (data as Record<string, unknown>).signedUrl;
    if (typeof nested === 'string' && nested.length > 0) return nested;
  }
  return null;
}
