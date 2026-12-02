import * as crypto from 'crypto';

/**
 * Device/location fingerprinting for the new-sign-in alert.
 *
 * DESIGN — why not the raw user-agent?
 * A raw UA string changes on every browser auto-update ("Chrome/126" →
 * "Chrome/127"), so exact-matching it would alert a user every few weeks for a
 * device they have used for years. That trains people to ignore the alert,
 * which is strictly worse than not sending it. We therefore reduce the UA to
 * the three attributes that actually change when the *device* changes, and
 * drop every version number:
 *
 *   browser family (chrome | firefox | safari | edge | opera | …)
 *   os family      (windows | macos | ios | android | linux | …)
 *   device class   (desktop | mobile | tablet | bot)
 *
 * …combined with the network the request came from, reduced to a prefix
 * (IPv4 /24, IPv6 /48) rather than the exact address. Consumer ISPs and mobile
 * carriers reassign the host portion of an address constantly; the prefix stays
 * put for a given home/office/carrier-region. Matching the full address would
 * make every DHCP lease renewal look like a new location.
 *
 * The pair is hashed into one opaque key. The hash is NOT a security control —
 * it is a fixed-width, indexable identity for the (device, network) pair. It
 * has a useful side effect: the alert rate-limit table stores only these
 * digests, so it holds no user-agent strings and no IP addresses — no PII.
 *
 * PRIVACY: every derivation here is pure, local string manipulation. Nothing in
 * this file performs I/O, and no address or UA is ever sent anywhere.
 */

export interface DeviceIdentity {
  /** Coarse browser family, no version. */
  browser: string;
  /** Coarse OS family, no version. */
  os: string;
  /** desktop | mobile | tablet | bot | unknown */
  device: string;
  /** Network prefix (IPv4 /24, IPv6 /48), or 'unknown'. */
  network: string;
}

/** Human-readable one-liner for the alert email, e.g. "Chrome on macOS (desktop)". */
export function describeDevice(identity: DeviceIdentity): string {
  const browser = titleCase(identity.browser);
  const os = OS_LABELS[identity.os] ?? titleCase(identity.os);
  if (identity.browser === 'unknown' && identity.os === 'unknown') {
    return 'An unrecognised browser';
  }
  return `${browser} on ${os} (${identity.device})`;
}

const OS_LABELS: Readonly<Record<string, string>> = {
  macos: 'macOS',
  ios: 'iOS',
  windows: 'Windows',
  android: 'Android',
  linux: 'Linux',
  chromeos: 'ChromeOS',
  unknown: 'an unknown system',
};

function titleCase(value: string): string {
  if (value.length === 0) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Order is load-bearing: Edge and Opera both embed "Chrome" in their UA, and
 * every Chromium browser embeds "Safari". Most specific token wins.
 */
const BROWSER_MATCHERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bedg(e|a|ios)?\//i, 'edge'],
  [/\bopr\/|\bopera\b/i, 'opera'],
  [/\bsamsungbrowser\//i, 'samsung internet'],
  [/\bvivaldi\//i, 'vivaldi'],
  [/\bbrave\//i, 'brave'],
  [/\bfirefox\/|\bfxios\//i, 'firefox'],
  [/\bchrome\/|\bcrios\//i, 'chrome'],
  [/\bsafari\//i, 'safari'],
];

const OS_MATCHERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bwindows nt\b|\bwin64\b|\bwindows\b/i, 'windows'],
  [/\biphone\b|\bipad\b|\bipod\b|\bios\b/i, 'ios'],
  [/\bmac os x\b|\bmacintosh\b/i, 'macos'],
  [/\bandroid\b/i, 'android'],
  [/\bcros\b/i, 'chromeos'],
  [/\blinux\b|\bx11\b/i, 'linux'],
];

const BOT_PATTERN = /\bbot\b|\bcrawler\b|\bspider\b|\bcurl\/|\bwget\/|\bpython-requests\b/i;

/** Reduce a raw user-agent to (browser, os, device) with all versions stripped. */
export function parseUserAgent(userAgent: string | null | undefined): {
  browser: string;
  os: string;
  device: string;
} {
  const ua = (userAgent ?? '').trim();
  if (ua.length === 0) {
    return { browser: 'unknown', os: 'unknown', device: 'unknown' };
  }

  if (BOT_PATTERN.test(ua)) {
    return { browser: 'unknown', os: 'unknown', device: 'bot' };
  }

  let browser = 'unknown';
  for (const [pattern, name] of BROWSER_MATCHERS) {
    if (pattern.test(ua)) {
      browser = name;
      break;
    }
  }

  let os = 'unknown';
  for (const [pattern, name] of OS_MATCHERS) {
    if (pattern.test(ua)) {
      os = name;
      break;
    }
  }

  // iPadOS 13+ reports a desktop Safari UA; the explicit iPad token is checked
  // first so those are still classed as tablets when present.
  let device = 'desktop';
  if (/\bipad\b|\btablet\b|\bkindle\b|\bplaybook\b/i.test(ua)) {
    device = 'tablet';
  } else if (/\bandroid\b/i.test(ua) && !/\bmobile\b/i.test(ua)) {
    // Android without the "Mobile" token is the standard tablet signal.
    device = 'tablet';
  } else if (/\bmobi\b|\bmobile\b|\biphone\b|\bipod\b|\bwindows phone\b/i.test(ua)) {
    device = 'mobile';
  }

  return { browser, os, device };
}

/**
 * Reduce an IP to its network prefix: IPv4 → /24 ("203.0.113.0/24"),
 * IPv6 → /48 ("2001:db8:1::/48"). IPv4-mapped IPv6 ("::ffff:203.0.113.5") is
 * unwrapped first so the same client behind different stacks matches itself.
 * Returns 'unknown' for anything unparseable — which fails toward "not a new
 * network", i.e. it never fabricates a location change out of a bad input.
 */
export function networkPrefix(ipAddress: string | null | undefined): string {
  const raw = (ipAddress ?? '').trim();
  if (raw.length === 0) return 'unknown';

  // Strip a zone index and any surrounding brackets/port from "[::1]:443".
  let ip = raw.replace(/^\[/, '').replace(/\](?::\d+)?$/, '');
  ip = ip.split('%')[0] ?? ip;

  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped && mapped[1]) ip = mapped[1];

  // Bare IPv4 with a port ("203.0.113.5:1234").
  const v4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(ip);
  if (v4WithPort && v4WithPort[1]) ip = v4WithPort[1];

  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const octets = [v4[1], v4[2], v4[3], v4[4]].map((o) => Number(o));
    if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return 'unknown';
    }
    return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
  }

  if (ip.includes(':')) {
    const groups = expandIpv6(ip);
    if (groups === null) return 'unknown';
    return `${groups[0]}:${groups[1]}:${groups[2]}::/48`;
  }

  return 'unknown';
}

/**
 * Expand a (possibly `::`-compressed) IPv6 literal to its 8 hex groups.
 * Returns null when the literal is malformed.
 */
function expandIpv6(ip: string): string[] | null {
  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const toGroups = (part: string): string[] =>
    part.length === 0 ? [] : part.split(':');

  const head = toGroups(halves[0] ?? '');
  const tail = halves.length === 2 ? toGroups(halves[1] ?? '') : [];

  let groups: string[];
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    groups = [...head, ...Array<string>(fill).fill('0'), ...tail];
  } else {
    groups = head;
  }

  if (groups.length !== 8) return null;
  const normalised: string[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    // Strip leading zeros so "0db8" and "db8" hash identically.
    normalised.push(group.toLowerCase().replace(/^0+(?=.)/, ''));
  }
  return normalised;
}

/** Full coarse identity for a request. */
export function deviceIdentity(
  userAgent: string | null | undefined,
  ipAddress: string | null | undefined,
): DeviceIdentity {
  const { browser, os, device } = parseUserAgent(userAgent);
  return { browser, os, device, network: networkPrefix(ipAddress) };
}

/**
 * Stable opaque key for a (device, network) pair. Pure SHA-256 over the coarse
 * attributes — no salt, because the value must be comparable across rows and
 * across time, and it protects nothing (the inputs are low-entropy and already
 * stored in `refresh_tokens`). Its job is de-duplication, not secrecy.
 */
export function fingerprintFor(
  userAgent: string | null | undefined,
  ipAddress: string | null | undefined,
): string {
  const id = deviceIdentity(userAgent, ipAddress);
  return crypto
    .createHash('sha256')
    .update(`${id.browser}|${id.os}|${id.device}|${id.network}`)
    .digest('hex');
}
