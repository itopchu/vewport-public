import { BadRequestException, Logger } from '@nestjs/common';
import { resolvePublicAddress, type PublicHostAddress } from './resolve-public-address.util';
import { pinnedFetch } from './pinned-fetch.util';
import { isPublicUrl } from '../../modules/widgets/util/is-public-url';

/**
 * The single choke point for a server-side fetch of a CALLER-SUPPLIED URL.
 *
 * Why this exists: the two SSRF guards (`isPublicUrl` static parse +
 * `assertHostResolvesPublic` DNS resolution) validate the URL they are given —
 * i.e. HOP 0 only. A plain `fetch(url, { redirect: 'follow' })` then lets the
 * upstream pick the FINAL connect target with a 3xx AFTER both guards have
 * returned true: `https://attacker.tld/r` passes every check, then answers
 * `302 Location: http://169.254.169.254/…` and Node's fetch happily connects to
 * the cloud-metadata endpoint, whose body is returned to the caller (full-read
 * SSRF, not just a reachability oracle). This helper follows redirects MANUALLY
 * and re-runs BOTH guards against every hop, so a redirect can never escape the
 * allow-list. It mirrors the pattern `webhook-delivery.processor.ts` already
 * uses (`redirect: 'manual'`).
 *
 * It ALSO strips sensitive request headers when a redirect crosses origin, so a
 * managed-auth credential attached for the intended host is never forwarded to
 * an attacker-chosen redirect target.
 *
 * Each hop connects only to its validated address through a dedicated dispatcher.
 * The URL hostname is retained for Host/SNI/certificate verification. No second
 * resolver, global dispatcher or proxy may replace that address.
 */

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const logger = new Logger('SafeFetch');

/**
 * Request headers dropped on a CROSS-ORIGIN redirect. Case-insensitive (matched
 * against the lower-cased header name). Callers pass any custom credential
 * header name they attached (e.g. a managed data-source's auth header) via
 * {@link SafeFetchOptions.stripOnCrossOriginRedirect} so it is stripped too.
 */
const ALWAYS_STRIP_CROSS_ORIGIN: readonly string[] = [
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-api-key',
];

export interface SafeFetchOptions {
  /** Max redirects to follow before giving up. Default 3. */
  maxRedirects?: number;
  /**
   * Extra header names (case-insensitive) to drop when a redirect crosses
   * origin — on top of the always-stripped auth/cookie set. Pass the name of
   * any credential header the caller injected for the intended host.
   */
  stripOnCrossOriginRedirect?: readonly string[];
}

function assertUrlAllowed(url: string, signal?: AbortSignal): Promise<PublicHostAddress> {
  if (!isPublicUrl(url)) {
    throw new BadRequestException('URL must target a public host');
  }
  return resolvePublicAddress(url, signal);
}

async function discardResponseBody(res: Response): Promise<void> {
  try { await res.body?.cancel(); }
  catch { logger.error('Upstream body cancellation failed', new Error('Sanitized response cancellation failure').stack); }
}

function stripSensitive(headers: Headers, extra: readonly string[]): Headers {
  const next = new Headers(headers);
  const drop = new Set(
    [...ALWAYS_STRIP_CROSS_ORIGIN, ...extra].map((h) => h.toLowerCase()),
  );
  for (const name of [...next.keys()]) {
    if (drop.has(name.toLowerCase())) next.delete(name);
  }
  return next;
}

/**
 * Fetch a caller-supplied URL safely: validate every hop against the SSRF
 * guards, follow redirects manually, and strip credential headers across
 * origins. Returns the FINAL non-redirect response (the caller reads/caps the
 * body — see {@link readCappedText}). A 3xx with no `Location` is returned
 * as-is so the caller sees a non-`ok` response.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: SafeFetchOptions = {},
): Promise<Response> {
  const maxRedirects = opts.maxRedirects ?? 3;
  const extraStrip = opts.stripOnCrossOriginRedirect ?? [];
  let currentUrl = rawUrl;
  let headers = new Headers(init.headers);

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const address = await assertUrlAllowed(currentUrl, init.signal ?? undefined);
    const res = await pinnedFetch(currentUrl, {
      ...init,
      headers,
      redirect: 'manual',
    }, address);
    if (!REDIRECT_STATUSES.has(res.status)) {
      // Existing consumers reject !ok without reading it. Discard untrusted error
      // bodies instead of leaving a dispatcher/socket waiting on unread bytes.
      if (!res.ok) await discardResponseBody(res);
      return res;
    }
    const location = res.headers.get('location');
    if (!location) {
      // A redirect status with no target — hand it back; the caller's `!res.ok`
      // branch rejects it. Do not chase an absent Location.
      await discardResponseBody(res); return res;
    }
    let nextUrl: string;
    try {
      nextUrl = new URL(location, currentUrl).toString();
    } catch {
      throw new BadRequestException('Upstream redirect target is not a valid URL');
    } finally {
      await discardResponseBody(res);
    }
    if (new URL(nextUrl).origin !== new URL(currentUrl).origin) {
      headers = stripSensitive(headers, extraStrip);
    }
    currentUrl = nextUrl;
  }
  throw new BadRequestException('Too many redirects');
}

/**
 * Read a response body as text with a hard byte cap enforced WHILE STREAMING —
 * a hostile upstream that ignores/omits `Content-Length` cannot buffer an
 * unbounded body into the api process before the cap is checked. Aborts and
 * throws the moment the cap is exceeded.
 */
export async function readCappedText(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await discardResponseBody(res);
    throw new BadRequestException('Upstream response exceeds the size cap');
  }
  if (!res.body) {
    // No readable stream (a bodyless 204/HEAD, or a synthetic response). Fall
    // back to buffered read with the same post-read cap — a real fetch response
    // always exposes a stream, so the streaming path above is what guards live
    // upstream traffic; this only covers the genuinely-bodyless case.
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new BadRequestException('Upstream response exceeds the size cap');
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new BadRequestException('Upstream response exceeds the size cap');
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Read a response body as bytes with a hard cap enforced while streaming.
 * This is the binary companion to {@link readCappedText}; callers that persist
 * remote assets must use it instead of `Response.arrayBuffer()`, which buffers
 * the complete upstream body before a size check can run.
 */
export async function readCappedBytes(
  res: Response,
  maxBytes: number,
): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await discardResponseBody(res);
    throw new BadRequestException('Upstream response exceeds the size cap');
  }
  if (!res.body) {
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new BadRequestException('Upstream response exceeds the size cap');
    }
    return bytes;
  }

  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new BadRequestException('Upstream response exceeds the size cap');
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}
