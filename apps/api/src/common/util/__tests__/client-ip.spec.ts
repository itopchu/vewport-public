import { resolveClientIp } from '../client-ip';

describe('resolveClientIp trust boundary', () => {
  it('uses validated Express resolution despite conflicting CF and XFF headers', () => {
    expect(resolveClientIp({ ip: '198.51.100.42', headers: {
      'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '203.0.113.8',
    }, socket: { remoteAddress: '172.18.0.5' } })).toBe('198.51.100.42');
  });

  it.each([undefined, '', 'not-an-ip', '198.51.100.42:9000', ['198.51.100.42'], 42].map(ip => [ip]))(
    'uses only the socket peer for invalid Express context %#', ip => {
      expect(resolveClientIp({ ip, headers: { 'cf-connecting-ip': '203.0.113.7',
        'x-forwarded-for': '203.0.113.8, 172.18.0.5' }, socket: { remoteAddress: '172.18.0.5' } }))
        .toBe('172.18.0.5');
    },
  );

  it('accepts real IPv6 and mapped IPv4 addresses from the resolver', () => {
    expect(resolveClientIp({ ip: '2001:db8:abcd:1::1' })).toBe('2001:db8:abcd:1::1');
    expect(resolveClientIp({ ip: '::ffff:198.51.100.42' })).toBe('::ffff:198.51.100.42');
  });

  it('does not use either scalar or array header values when trusted context is absent', () => {
    for (const value of ['203.0.113.7', ['203.0.113.7', '203.0.113.8']]) {
      expect(resolveClientIp({ headers: { 'cf-connecting-ip': value, 'x-forwarded-for': value } })).toBe('unknown');
    }
  });

  it('does not let a malformed socket address mint an arbitrary tracker', () => {
    expect(resolveClientIp({ socket: { remoteAddress: 'caller-chosen-key' } })).toBe('unknown');
    expect(resolveClientIp({})).toBe('unknown');
  });
});
