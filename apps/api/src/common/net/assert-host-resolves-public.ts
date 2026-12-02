import { resolvePublicAddress } from './resolve-public-address.util';

export { PRIVATE_NETWORK_REJECTED } from './resolve-public-address.util';

/**
 * Second-line SSRF defence against DNS rebinding and internal hostnames.
 *
 * The static {@link isPublicUrl} guard only inspects the URL's literal host, so
 * a name such as `internal.corp.example` (or an attacker-controlled domain
 * pinned to `169.254.169.254`) sails through it. This resolves the hostname and
 * rejects the request if ANY A/AAAA record points at a private, loopback,
 * link-local, CGNAT, or cloud-metadata address — reusing the exact same range
 * predicates as the static guard so both lines agree.
 *
 * Call it right before a server-side fetch of a user-controlled URL, AFTER the
 * static check. It does not fully close the sub-millisecond resolve→connect
 * race (only connect-time IP pinning does), but it blocks the realistic attack
 * where a hostname simply resolves to an internal address. Literal-IP hosts are
 * checked directly without DNS. SafeFetch additionally pins the validated address;
 * this legacy preflight-only wrapper does not pin its caller's transport.
 */
export async function assertHostResolvesPublic(rawUrl: string): Promise<void> {
  await resolvePublicAddress(rawUrl);
}
