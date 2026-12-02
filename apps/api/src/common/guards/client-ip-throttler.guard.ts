import { Injectable, type ExecutionContext } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  ThrottlerGuard,
  type ThrottlerGenerateKeyFunction,
  type ThrottlerGetTrackerFunction,
  type ThrottlerOptions,
} from '@nestjs/throttler';
import { resolveClientIp } from '../util/client-ip';

/**
 * `ThrottlerGuard` that buckets rate-limit counters on the REAL public
 * client IP rather than the raw TCP peer.
 *
 * Express resolves req.ip using the configured trust-proxy hop policy. The
 * shared resolver validates that address and falls back only to the socket peer.
 * It never trusts CF-Connecting-IP or raw X-Forwarded-For independently. Direct
 * runs default to zero trusted hops; private proxied ingress must configure its
 * exact hop count and prevent shorter paths from bypassing that proxy.
 *
 * ---------------------------------------------------------------------------
 * SECURITY (2026-07-19) — why this guard no longer trusts `Authorization`.
 *
 * This guard previously bucketed ANY request carrying a `Bearer` value by the
 * sha256 of that value, with zero validation. Because it is the global
 * `APP_GUARD` it runs BEFORE authentication, so the "token" was nothing but an
 * attacker-chosen header: sending a fresh random nonce per request minted a
 * brand-new counter every time and the limit never fired. That removed the
 * brake from credential stuffing on `/auth/login`, forgot-password mail
 * bombing, pairing-code guessing on `POST /player/pair`, and 2FA brute force —
 * where the HTTP throttle was the ONLY control over a 6-digit code.
 *
 * The invariant now is: a token bucket is used ONLY where a raw header cannot
 * buy one. Concretely, in priority order —
 *   1. A principal VERIFIED upstream and attached to the request (`req.user`,
 *      `req.screen`, `req.apiKeyId`). Not populated for the global guard today
 *      (auth runs after it), but honoured first so the guard stays correct if
 *      it is ever applied route-scoped, behind an auth guard.
 *   2. An explicit, auditable ALLOW-LIST of hot-path handlers
 *      ({@link TOKEN_BUCKETED_HANDLERS}) — and only there is an unverified
 *      Bearer value used as a bucket key.
 *   3. Everything else: forced IP keying. No header can change the key.
 *
 * The allow-list is keyed on `Controller.handler`, not on a URL path, so it
 * cannot drift out of sync with a route rename silently in the UNSAFE
 * direction: if a handler is renamed the entry stops matching and that route
 * falls back to IP keying (more throttling, never less).
 * ---------------------------------------------------------------------------
 *
 * WHY the allow-list exists at all: a retail venue runs many screens behind one
 * router and the back-office dashboard shares that egress IP. Pure IP keying
 * let one busy address starve a screen of its content — the live 429 on
 * `/player/config` this exception was originally written for. Per-screen
 * keying restores that fairness for the polling hot path only.
 *
 * The residual risk of keying an UNVERIFIED token on those four handlers — an
 * attacker rotating nonces still gets a fresh bucket there — is closed by
 * {@link PLAYER_IP_CEILING_MULTIPLIER}: allow-listed handlers are ALSO checked
 * against a generous per-IP ceiling, so nonce rotation is bounded per source
 * even though the per-screen bucket stays fair. The token is hashed so a raw
 * secret never lands in a counter key.
 *
 * Registered as the global `APP_GUARD` in `AppModule` in place of the
 * stock `ThrottlerGuard`.
 */

/**
 * The ONLY handlers permitted to bucket on an unverified Bearer token, as
 * `<ControllerClass>.<handlerName>`. These are the player polling endpoints:
 * every paired device hits them on a fixed interval, they are authenticated by
 * `ScreenTokenGuard` / `TileTokenGuard` immediately after this guard, and they
 * are the ones that produced real-world 429s under shared-egress venues.
 *
 * Adding an entry here weakens rate limiting for that route — a route reachable
 * without a valid token MUST NOT be listed. Never list an auth, pairing,
 * password-reset, or webhook handler.
 */
const TOKEN_BUCKETED_HANDLERS: ReadonlySet<string> = new Set([
  'PlayerApiController.getConfig',
  'PlayerApiController.heartbeat',
  'PlayerApiController.getTileConfig',
  'PlayerApiController.tileHeartbeat',
]);

/**
 * Per-IP ceiling applied to {@link TOKEN_BUCKETED_HANDLERS}, as a multiple of
 * the route's effective limit (`THROTTLE_LIMIT`, 100/min by default → 1200/min).
 *
 * Derived from the configured limit rather than a new env var so it tracks any
 * operator tuning of `THROTTLE_LIMIT` and needs no deploy change — the same
 * "single-source the value" reasoning as the derived TOTP challenge key in
 * `AuthService`. Sized so it can never fire for a legitimate venue (a
 * 100-screen site polling config + heartbeat every 30s is ~400 req/min) while
 * still bounding a nonce-rotating attacker to a fixed budget per source IP.
 */
const PLAYER_IP_CEILING_MULTIPLIER = 12;

/** Bucket-key namespaces. Distinct prefixes keep the key spaces disjoint. */
const KEY_USER = 'usr:';
const KEY_SCREEN = 'scr:';
const KEY_API_KEY = 'key:';
const KEY_TOKEN = 'tok:';
const KEY_IP = 'ip:';
const KEY_IP_CEILING = 'ipceil:';

/**
 * Shape of the request fields this guard reads. All optional — the guard runs
 * before authentication, so the principal fields are normally absent. The
 * `ip` / `socket` members exist so the object also satisfies `resolveClientIp`.
 */
interface ThrottledRequest {
  ip?: unknown;
  headers?: Record<string, unknown>;
  socket?: { remoteAddress?: unknown };
  user?: { id?: unknown };
  screen?: { id?: unknown };
  apiKeyId?: unknown;
}

@Injectable()
export class ClientIpThrottlerGuard extends ThrottlerGuard {
  /**
   * Wraps the stock per-throttler check so the tracker can see the
   * `ExecutionContext`. `getTracker(req)` receives only the request, which is
   * not enough to consult the handler allow-list — and a path-string sniffed
   * off the request would be the very "trust the client's framing" mistake this
   * class exists to remove. The context names the handler Nest actually routed
   * to, which no header can influence.
   *
   * On an allow-listed handler the per-IP ceiling is checked FIRST so the
   * `X-RateLimit-*` headers the caller ends up seeing describe its own
   * per-screen bucket (the second, narrower check wins the header write).
   */
  protected async handleRequest(
    context: ExecutionContext,
    limit: number,
    ttl: number,
    throttler: ThrottlerOptions,
    _getTracker: ThrottlerGetTrackerFunction,
    generateKey: ThrottlerGenerateKeyFunction,
  ): Promise<boolean> {
    const tokenBucketed = TOKEN_BUCKETED_HANDLERS.has(this.handlerKey(context));

    if (tokenBucketed) {
      const ceilingTracker: ThrottlerGetTrackerFunction = (
        req: Record<string, unknown>,
      ) => KEY_IP_CEILING + ipBucketKey(resolveClientIp(req as ThrottledRequest));
      await super.handleRequest(
        context,
        limit * PLAYER_IP_CEILING_MULTIPLIER,
        ttl,
        throttler,
        ceilingTracker,
        generateKey,
      );
    }

    const tracker: ThrottlerGetTrackerFunction = (req: Record<string, unknown>) =>
      this.trackerFor(req as ThrottledRequest, tokenBucketed);

    return super.handleRequest(context, limit, ttl, throttler, tracker, generateKey);
  }

  /**
   * `<ControllerClass>.<handlerName>` for the route Nest resolved. Used only to
   * consult {@link TOKEN_BUCKETED_HANDLERS}.
   */
  private handlerKey(context: ExecutionContext): string {
    return context.getClass().name + '.' + context.getHandler().name;
  }

  /**
   * Resolve the rate-limit bucket key. See the class docblock for the ordering
   * rationale; the short version is that only a principal some upstream guard
   * has already VERIFIED, or an explicitly allow-listed hot-path handler, may
   * displace IP keying.
   */
  private trackerFor(req: ThrottledRequest, tokenBucketed: boolean): string {
    const userId = req.user?.id;
    if (typeof userId === 'string' && userId.length > 0) {
      return KEY_USER + userId;
    }
    const screenId = req.screen?.id;
    if (typeof screenId === 'string' && screenId.length > 0) {
      return KEY_SCREEN + screenId;
    }
    const apiKeyId = req.apiKeyId;
    if (typeof apiKeyId === 'string' && apiKeyId.length > 0) {
      return KEY_API_KEY + apiKeyId;
    }

    if (tokenBucketed) {
      const token = bearerToken(req.headers);
      if (token) {
        return KEY_TOKEN + createHash('sha256').update(token).digest('hex');
      }
    }

    return KEY_IP + ipBucketKey(resolveClientIp(req));
  }

  /**
   * Retained (and hardened) so any caller reaching the base class's default
   * tracker path — e.g. a future route-scoped `@ThrottlerGetTracker` — still
   * gets IP keying rather than the stock `req.ip`, which is the proxy address.
   */
  protected getTracker(req: Record<string, unknown>): Promise<string> {
    return Promise.resolve(KEY_IP + ipBucketKey(resolveClientIp(req)));
  }
}

/** Extract a non-empty `Bearer` value, or null. Never throws on a malformed header. */
function bearerToken(headers: Record<string, unknown> | undefined): string | null {
  const auth = headers?.['authorization'];
  if (typeof auth !== 'string') {
    return null;
  }
  const [scheme, token] = auth.split(' ');
  return scheme === 'Bearer' && token && token.length > 0 ? token : null;
}

/**
 * Collapse a resolved client IP to the value used as a rate-limit bucket key.
 *
 * For IPv4 one address is one client, so IPv4 (and the `unknown` sentinel
 * {@link resolveClientIp} returns) is keyed verbatim. IPv6 is different: a
 * single subscriber is routinely allocated an entire /64 (or larger), so an
 * attacker can rotate the low 64 bits to mint a brand-new address — and thus a
 * brand-new counter — on every request, emptying the per-IP throttle and
 * reopening the exact credential-stuffing / brute-force bypass this guard
 * exists to close (the same hole the header token bucket was already hardened
 * against, via a different input). Bucketing a real IPv6 address on its /64
 * network prefix removes that lever: the whole prefix shares one counter.
 *
 * - No `:` → IPv4 or the `unknown` sentinel → returned unchanged.
 * - Contains `.` → an IPv4-mapped IPv6 address (e.g. `::ffff:203.0.113.5`),
 *   which still identifies a single IPv4 host → returned unchanged.
 * - Otherwise a real IPv6 address → expanded to its 8 hextets and collapsed to
 *   the first four (the /64 prefix), returned with a `::/64` marker so the key
 *   is visibly a prefix and disjoint from any full-address key.
 *
 * Runs before authentication on every request, so it NEVER throws: any parse
 * failure falls back to the raw address (fail toward the pre-existing
 * behaviour), never an exception.
 */
export function ipBucketKey(ip: string): string {
  // No colon → IPv4 or the 'unknown' sentinel. One address = one client.
  if (!ip.includes(':')) {
    return ip;
  }
  // IPv4-mapped IPv6 (e.g. '::ffff:203.0.113.5') still names a single IPv4
  // host — masking it would collapse unrelated hosts, so leave it unchanged.
  if (ip.includes('.')) {
    return ip;
  }
  try {
    // Strip surrounding brackets ('[2001:db8::1]') and any zone id ('%eth0')
    // before parsing.
    let addr = ip;
    if (addr.startsWith('[') && addr.endsWith(']')) {
      addr = addr.slice(1, -1);
    }
    const zoneAt = addr.indexOf('%');
    if (zoneAt !== -1) {
      addr = addr.slice(0, zoneAt);
    }
    const hextets = expandIpv6(addr);
    if (hextets === null) {
      return ip;
    }
    // /64 network prefix = the first four hextets.
    return hextets.slice(0, 4).join(':') + '::/64';
  } catch {
    return ip;
  }
}

/**
 * Expand an IPv6 address to its 8 normalised hextets (leading zeros stripped,
 * lower-cased), resolving a single `::` zero-compression run. Returns `null`
 * for anything that is not a well-formed 8-group IPv6 address so the caller can
 * fall back to the raw string. Self-contained by design — no import from the
 * auth layer's device-fingerprint helper.
 */
function expandIpv6(addr: string): string[] | null {
  const runs = addr.split('::');
  if (runs.length > 2) {
    // More than one '::' is illegal — ambiguous zero run.
    return null;
  }

  let hextets: string[];
  if (runs.length === 2) {
    const left = runs[0] === '' ? [] : runs[0].split(':');
    const right = runs[1] === '' ? [] : runs[1].split(':');
    const missing = 8 - (left.length + right.length);
    if (missing < 1) {
      return null;
    }
    hextets = [...left, ...new Array<string>(missing).fill('0'), ...right];
  } else {
    hextets = addr.split(':');
    if (hextets.length !== 8) {
      return null;
    }
  }

  const normalized: string[] = [];
  for (const hextet of hextets) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(hextet)) {
      return null;
    }
    normalized.push(parseInt(hextet, 16).toString(16));
  }
  return normalized;
}
