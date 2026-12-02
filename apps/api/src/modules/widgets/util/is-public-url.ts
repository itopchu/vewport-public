/**
 * SSRF guard — reject URLs that target private networks (RFC1918), loopback,
 * link-local, `.local` mDNS, IPv6 ULA, or any non-http(s) scheme. An
 * authenticated tenant could otherwise use a proxy endpoint as a
 * private-network scanner or to reach internal services. Runs before the
 * outbound fetch; the fetch itself is still guarded by a timeout.
 *
 * IMPORTANT: this is a STATIC (parse-time) check of the literal host. Node's
 * WHATWG `URL` parser canonicalises every numeric IPv4 encoding (decimal
 * `2130706433`, hex `0x7f000001`, octal `0177.0.0.1`, short `127.1`) to dotted
 * decimal before we see it, so the IPv4 path below catches them all. It does
 * NOT defend against DNS rebinding (a hostname that resolves to a private IP);
 * fetchers that take fully user-controlled URLs must additionally pin the
 * resolved IP at connect time — see {@link assertPublicAddress} /
 * `safe-fetch.ts`.
 */
export function isPublicUrl(input: string): boolean {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;

  const host = u.hostname.toLowerCase();
  if (!host) return false;

  // IPv6 literal (Node always wraps these in brackets).
  if (host.startsWith('[')) {
    return !isBlockedIpv6Host(host);
  }

  // Dotted-quad IPv4. Every numeric encoding has already been canonicalised to
  // this form by the URL parser, so this single branch covers them all.
  const m4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m4) {
    const octets = [Number(m4[1]), Number(m4[2]), Number(m4[3]), Number(m4[4])];
    if (octets.some((n) => n > 255)) return false; // malformed
    return !isBlockedIpv4(octets);
  }

  // An all-numeric host that did not parse as a valid dotted-quad is suspicious
  // (a malformed IP literal, not a routable DNS name) — reject it rather than
  // treat it as a hostname.
  if (/^[0-9.]+$/.test(host)) return false;

  // DNS hostname.
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (host.endsWith('.local')) return false;
  return true;
}

/**
 * True when an IPv4 (given as four octets) is in a blocked range: this-network,
 * private (RFC1918), CGNAT, loopback, link-local, IETF protocol assignments,
 * benchmarking, or limited broadcast. Shared by the IPv4 and IPv6-embedded
 * paths so both encodings enforce one rule.
 */
export function isBlockedIpv4(octets: number[]): boolean {
  const [a, b, c, d] = octets;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
  if (a === 127) return true; // 127/8 loopback
  if (a === 169 && b === 254) return true; // 169.254/16 link-local + metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12 private
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF
  if (a === 192 && b === 168) return true; // 192.168/16 private
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18/15 benchmark
  if (a === 255 && b === 255 && c === 255 && d === 255) return true; // broadcast
  return false;
}

/**
 * True when a bracketed IPv6 literal targets a blocked address: unspecified
 * `::`, loopback `::1`, link-local/site-local `fe80::/10`+`fec0::/10`, ULA
 * `fc00::/7`, or an embedded IPv4 (IPv4-mapped `::ffff:a.b.c.d`, IPv4-compatible
 * `::a.b.c.d`, or NAT64 `64:ff9b::a.b.c.d`) that itself lands in a blocked IPv4
 * range. Node canonicalises the embedded IPv4 into hex hextets, which this
 * decodes back. Only addresses that are fully zero-prefixed (start with `::`,
 * or the well-known NAT64 prefix) are treated as embedding an IPv4, so genuine
 * public addresses like `2001:db8::1:2` are never misread.
 */
export function isBlockedIpv6Host(bracketed: string): boolean {
  const h = bracketed.replace(/^\[/, '').replace(/\]$/, '');
  if (h === '::' || h === '::1') return true;
  if (/^fe[89a-f]/.test(h)) return true; // fe80::/10 link-local + fec0::/10 site-local
  if (/^f[cd]/.test(h)) return true; // fc00::/7 unique-local

  const embedded = extractEmbeddedIpv4(h);
  if (embedded) return isBlockedIpv4(embedded);
  return false;
}

function extractEmbeddedIpv4(h: string): number[] | null {
  const prefix = '(?:::ffff:|::|64:ff9b::)';
  const dotted = h.match(
    new RegExp('^' + prefix + '(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$'),
  );
  if (dotted) {
    const octets = [
      Number(dotted[1]),
      Number(dotted[2]),
      Number(dotted[3]),
      Number(dotted[4]),
    ];
    if (octets.some((n) => n > 255)) return null;
    return octets;
  }
  const hex = h.match(new RegExp('^' + prefix + '([0-9a-f]{1,4}):([0-9a-f]{1,4})$'));
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }
  return null;
}
