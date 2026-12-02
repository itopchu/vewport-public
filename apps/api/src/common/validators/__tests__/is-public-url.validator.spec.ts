import 'reflect-metadata';
import { validateSync } from 'class-validator';
import { IsPublicUrl } from '../is-public-url.validator';

class Target {
  @IsPublicUrl()
  url?: string | null;
}

function errorsFor(value: string | null | undefined): number {
  const t = new Target();
  t.url = value;
  return validateSync(t).length;
}

describe('IsPublicUrl', () => {
  it('accepts a public https URL', () => {
    expect(errorsFor('https://example.com/hook')).toBe(0);
  });

  it('accepts a public http URL', () => {
    expect(errorsFor('http://api.partner.io/integrations/vewport')).toBe(0);
  });

  it.each([
    'http://localhost/hook',
    'http://127.0.0.1/hook',
    'http://10.0.0.5/hook',
    'http://192.168.1.10/hook',
    'http://172.16.0.1/hook',
    'http://169.254.169.254/latest/meta-data/', // cloud metadata
    'http://internal.local/hook',
    'http://[::1]/hook',
    'ftp://example.com/hook', // non-http(s) scheme
    'not-a-url',
    // Encoded IPv4 forms — Node canonicalises these to dotted-decimal, so the
    // guard must still reject them (these were the suspected bypasses).
    'http://2130706433/', // = 127.0.0.1
    'http://0x7f000001/', // hex = 127.0.0.1
    'http://0177.0.0.1/', // octal = 127.0.0.1
    'http://127.1/', // short form = 127.0.0.1
    'http://017700000001/', // single octal = 127.0.0.1
    'http://0/', // = 0.0.0.0
    // IPv4-mapped / -compatible / NAT64 IPv6 carrying a private IPv4.
    'http://[::ffff:127.0.0.1]/', // mapped loopback
    'http://[::ffff:10.0.0.1]/', // mapped private
    'http://[::ffff:169.254.169.254]/', // mapped metadata
    'http://[::127.0.0.1]/', // IPv4-compatible loopback
    'http://[64:ff9b::127.0.0.1]/', // NAT64 loopback
    'http://[::]/', // unspecified
    // Other private / internal IPv6.
    'http://[fc00::1]/', // ULA
    'http://[fd12:3456::1]/', // ULA
    'http://[fe80::1]/', // link-local
    'http://[fec0::1]/', // site-local (deprecated)
    // Other blocked IPv4 ranges.
    'http://100.64.0.1/', // CGNAT
    'http://255.255.255.255/', // broadcast
  ])('rejects the non-public / unsafe target %s', (value) => {
    expect(errorsFor(value)).toBe(1);
  });

  it.each([
    'https://example.com/hook',
    'http://api.partner.io/x',
    'http://[2001:db8::1]/', // public IPv6 (documentation range, treated public)
    'http://[2001:db8::1:2]/', // not misread as an embedded IPv4
    'http://[::ffff:8.8.8.8]/', // mapped PUBLIC IPv4 is allowed
    'http://8.8.8.8/',
  ])('accepts the public target %s', (value) => {
    expect(errorsFor(value)).toBe(0);
  });

  it('passes a null/undefined value (combine with presence checks)', () => {
    expect(errorsFor(null)).toBe(0);
    expect(errorsFor(undefined)).toBe(0);
  });
});
