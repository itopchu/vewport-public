import { isIP } from 'net';

/** Fields supplied by Express or the underlying connection, never header identity. */
interface IpBearingRequest {
  ip?: unknown;
  headers?: Record<string, unknown>;
  socket?: { remoteAddress?: unknown };
}

/**
 * Use Express's address, resolved according to the configured trust-proxy policy.
 * Raw CF-Connecting-IP/X-Forwarded-For values do not attest a trusted ingress and
 * must never create rate-limit buckets, session identities or audit addresses.
 * Without Express context use only the actual socket peer; malformed/missing
 * context collapses to one conservative sentinel rather than a caller-chosen key.
 */
export function resolveClientIp(req: IpBearingRequest): string {
  if (typeof req.ip === 'string' && isIP(req.ip) !== 0) return req.ip;
  const remote = req.socket?.remoteAddress;
  if (typeof remote === 'string' && isIP(remote) !== 0) return remote;
  return 'unknown';
}
