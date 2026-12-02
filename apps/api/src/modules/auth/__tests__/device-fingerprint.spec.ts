import {
  describeDevice,
  deviceIdentity,
  fingerprintFor,
  networkPrefix,
  parseUserAgent,
} from '../device-fingerprint';

const CHROME_MAC_126 =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const CHROME_MAC_131 =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FIREFOX_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0';
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const EDGE_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0';

describe('parseUserAgent', () => {
  it('strips the version so a browser auto-update keeps the same identity', () => {
    expect(parseUserAgent(CHROME_MAC_126)).toEqual(
      parseUserAgent(CHROME_MAC_131),
    );
    expect(parseUserAgent(CHROME_MAC_126)).toEqual({
      browser: 'chrome',
      os: 'macos',
      device: 'desktop',
    });
  });

  it('prefers the most specific family token (Edge is not Chrome, Chrome is not Safari)', () => {
    expect(parseUserAgent(EDGE_WIN).browser).toBe('edge');
    expect(parseUserAgent(CHROME_MAC_126).browser).toBe('chrome');
    expect(parseUserAgent(FIREFOX_WIN)).toEqual({
      browser: 'firefox',
      os: 'windows',
      device: 'desktop',
    });
  });

  it('classifies mobile and tablet devices', () => {
    expect(parseUserAgent(SAFARI_IPHONE)).toEqual({
      browser: 'safari',
      os: 'ios',
      device: 'mobile',
    });
    // Android WITHOUT the "Mobile" token is the standard tablet signal.
    expect(
      parseUserAgent(
        'Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      ).device,
    ).toBe('tablet');
  });

  it('flags bots and degrades gracefully on empty input', () => {
    expect(parseUserAgent('curl/8.4.0').device).toBe('bot');
    expect(parseUserAgent('')).toEqual({
      browser: 'unknown',
      os: 'unknown',
      device: 'unknown',
    });
    expect(parseUserAgent(null).browser).toBe('unknown');
  });
});

describe('networkPrefix', () => {
  it('collapses an IPv4 address to its /24 so a DHCP lease change is not a new location', () => {
    expect(networkPrefix('203.0.113.5')).toBe('203.0.113.0/24');
    expect(networkPrefix('203.0.113.200')).toBe('203.0.113.0/24');
    expect(networkPrefix('203.0.113.5')).toBe(networkPrefix('203.0.113.99'));
  });

  it('treats a different /24 as a different network', () => {
    expect(networkPrefix('203.0.113.5')).not.toBe(networkPrefix('198.51.100.5'));
  });

  it('collapses IPv6 to its /48 and normalises compressed / zero-padded forms', () => {
    expect(networkPrefix('2001:0db8:0001:0002:0003:0004:0005:0006')).toBe(
      '2001:db8:1::/48',
    );
    expect(networkPrefix('2001:db8:1::9')).toBe('2001:db8:1::/48');
  });

  it('unwraps IPv4-mapped IPv6 so one client matches itself across stacks', () => {
    expect(networkPrefix('::ffff:203.0.113.5')).toBe('203.0.113.0/24');
  });

  it('strips brackets, ports and zone indices', () => {
    expect(networkPrefix('203.0.113.5:44321')).toBe('203.0.113.0/24');
    expect(networkPrefix('[2001:db8:1::9]:443')).toBe('2001:db8:1::/48');
    expect(networkPrefix('fe80::1%eth0')).toBe('fe80:0:0::/48');
  });

  it('returns "unknown" for unparseable input rather than inventing a network', () => {
    expect(networkPrefix(null)).toBe('unknown');
    expect(networkPrefix('')).toBe('unknown');
    expect(networkPrefix('not-an-ip')).toBe('unknown');
    expect(networkPrefix('999.1.1.1')).toBe('unknown');
  });
});

describe('fingerprintFor', () => {
  it('is stable across a browser version bump on the same network', () => {
    expect(fingerprintFor(CHROME_MAC_126, '203.0.113.5')).toBe(
      fingerprintFor(CHROME_MAC_131, '203.0.113.5'),
    );
  });

  it('is stable across host-portion IP churn inside the same /24', () => {
    expect(fingerprintFor(CHROME_MAC_126, '203.0.113.5')).toBe(
      fingerprintFor(CHROME_MAC_126, '203.0.113.201'),
    );
  });

  it('changes when the device changes', () => {
    expect(fingerprintFor(CHROME_MAC_126, '203.0.113.5')).not.toBe(
      fingerprintFor(FIREFOX_WIN, '203.0.113.5'),
    );
  });

  it('changes when the network changes (new-location detection)', () => {
    expect(fingerprintFor(CHROME_MAC_126, '203.0.113.5')).not.toBe(
      fingerprintFor(CHROME_MAC_126, '198.51.100.5'),
    );
  });

  it('produces a fixed-width hex digest that leaks no user-agent or IP text', () => {
    const fp = fingerprintFor(CHROME_MAC_126, '203.0.113.5');
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(fp).not.toContain('203');
    expect(fp.toLowerCase()).not.toContain('chrome');
  });
});

describe('describeDevice', () => {
  it('renders a human-readable device line for the alert email', () => {
    expect(describeDevice(deviceIdentity(CHROME_MAC_126, '203.0.113.5'))).toBe(
      'Chrome on macOS (desktop)',
    );
    expect(describeDevice(deviceIdentity(SAFARI_IPHONE, '203.0.113.5'))).toBe(
      'Safari on iOS (mobile)',
    );
  });

  it('degrades to a neutral phrase when nothing is recognisable', () => {
    expect(describeDevice(deviceIdentity('', null))).toBe(
      'An unrecognised browser',
    );
  });
});
