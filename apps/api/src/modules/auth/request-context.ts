import type { Request } from 'express';
import { resolveClientIp } from '../../common/util/client-ip';
import type { RequestContext } from './auth.service';

/**
 * Builds the per-request (IP + user-agent) context the session issuer stamps
 * onto the refresh-token row a sign-in mints. That single pair feeds three
 * downstream consumers, so getting it wrong here is wrong everywhere:
 *
 *   1. `GET /auth/sessions` — the address the user reads to judge their own
 *      device list.
 *   2. the new-device alert fingerprint (`device-fingerprint.ts`).
 *   3. the "known devices" set the alert compares against on the NEXT sign-in.
 *
 * SECURITY — session and alert identity use the same validated Express address
 * as request limiting. Express applies the explicit trust-proxy policy; the
 * resolver falls back only to the socket peer. Raw CF/XFF headers cannot attest
 * a trusted ingress or a known device, even if they contain a valid IP string.
 *
 * Shared by `auth.controller` and `saml.controller`. Both mint sessions, and
 * they previously carried byte-identical private copies of this helper — which
 * is exactly how the header trust survived in one place after being fixed in
 * the other. One export, one place to audit.
 */
export function extractRequestContext(req: Request): RequestContext {
  const userAgentHeader = req.headers['user-agent'];
  const userAgent = Array.isArray(userAgentHeader)
    ? userAgentHeader[0]
    : userAgentHeader;

  return {
    // Always a non-empty string ('unknown' as the last resort), so a session
    // row never loses its address column to a missing header.
    ipAddress: resolveClientIp(req),
    userAgent: userAgent ?? undefined,
  };
}
