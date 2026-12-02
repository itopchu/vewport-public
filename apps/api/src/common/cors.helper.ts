/**
 * CORS allowlist helpers shared between the REST app (`main.ts`) and the
 * WebSocket gateways. Phase 6 hardening: the `[~]` CORS gate flips to `[x]`
 * once the `CORS_ORIGINS` env var governs both transports — previously the
 * gateways used `cors: { origin: true, credentials: true }`, which echoes
 * back any Origin header and effectively disables the allowlist.
 *
 * `parseCorsOrigins` accepts every shape we observe in practice:
 *   - `undefined` / `null`               → wildcard (dev default)
 *   - `'*'` (literal)                    → wildcard
 *   - `'https://app.example.com'`        → single origin
 *   - `'https://a.com, https://b.com'`   → comma-separated multi-origin
 *   - `string[]`                         → already-parsed (Zod transform output)
 *
 * Whitespace and empty entries are trimmed and dropped. An empty/whitespace-
 * only allowlist falls back to wildcard rather than locking the API down to
 * "no origin allowed", which would be a hard-to-debug deploy footgun.
 *
 * `buildCorsOriginValidator` returns a callback compatible with the `cors`
 * package's CustomOrigin signature. Server-to-server requests (no Origin
 * header) are always allowed — refusing them would break health probes and
 * internal callers (Decision: align with NestJS's default permissive
 * behaviour for non-browser clients).
 */

/**
 * Local alias for the `cors` package's CustomOrigin callback. We intentionally
 * widen `requestOrigin` to `string | undefined` to reflect runtime behaviour:
 * the underlying `cors` middleware passes `undefined` when the request has no
 * `Origin` header (server-to-server, curl, k6 without `-H Origin`). The
 * NestJS-shipped type narrows this to `string`, which is wrong in practice.
 */
export type CorsOriginCallback = (
  err: Error | null,
  origin?: boolean | string | RegExp | (string | RegExp)[],
) => void;

export type CorsOriginValidator = (
  requestOrigin: string | undefined,
  callback: CorsOriginCallback,
) => void;

export type CorsOriginInput = string | string[] | null | undefined;

/**
 * Parse the `CORS_ORIGINS` env value into a normalized allowlist.
 *
 * Returns the literal string `'*'` to signal wildcard, or a frozen array
 * of trimmed non-empty origins to signal an explicit allowlist.
 */
export function parseCorsOrigins(
  input: CorsOriginInput,
): readonly string[] | '*' {
  if (input === undefined || input === null) {
    return '*';
  }

  if (Array.isArray(input)) {
    const trimmed = input
      .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter((entry) => entry.length > 0);
    if (trimmed.length === 0) {
      return '*';
    }
    if (trimmed.length === 1 && trimmed[0] === '*') {
      return '*';
    }
    return Object.freeze([...trimmed]);
  }

  // string
  const raw = input.trim();
  if (raw.length === 0 || raw === '*') {
    return '*';
  }

  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length === 0) {
    return '*';
  }
  if (parts.length === 1 && parts[0] === '*') {
    return '*';
  }
  return Object.freeze([...parts]);
}

/**
 * Build a `cors`-compatible origin validator from the allowlist env value.
 *
 * - Wildcard input → always allow.
 * - No-origin requests (no `Origin` header) → always allow.
 * - Otherwise → strict equality match against the allowlist; non-matching
 *   origins resolve to `callback(null, false)`. The `cors` middleware
 *   translates that into a missing `Access-Control-Allow-Origin` header,
 *   which the browser then blocks. We intentionally do NOT pass an Error
 *   to the callback — that would surface as a 500 instead of a CORS reject.
 */
export function buildCorsOriginValidator(
  input: CorsOriginInput,
): CorsOriginValidator {
  const parsed = parseCorsOrigins(input);

  if (parsed === '*') {
    return (_origin, callback): void => {
      callback(null, true);
    };
  }

  const allowSet = new Set<string>(parsed);

  return (origin, callback): void => {
    if (origin === undefined || origin === null || origin.length === 0) {
      callback(null, true);
      return;
    }
    callback(null, allowSet.has(origin));
  };
}
