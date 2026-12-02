import { BadRequestException } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isBlockedIpv4, isBlockedIpv6Host, isPublicUrl } from '../../modules/widgets/util/is-public-url';

export interface PublicHostAddress { address: string; family: 4 | 6 }
export const PRIVATE_NETWORK_REJECTED = 'PRIVATE_NETWORK_REJECTED';

function refused(message: string): BadRequestException { return new BadRequestException({ code: PRIVATE_NETWORK_REJECTED, message }); }

function checked(address: string, family: number): PublicHostAddress {
  if ((family !== 4 && family !== 6) || isIP(address) !== family ||
      (family === 4 ? isBlockedIpv4(address.split('.').map(Number)) : isBlockedIpv6Host('[' + address.toLowerCase() + ']'))) {
    throw refused('Host resolves to a private or internal address and was rejected (SSRF guard).');
  }
  return { address, family };
}

/** One validated answer is returned for connection pinning; every answer must pass, including mixed A/AAAA sets. */
export async function resolvePublicAddress(rawUrl: string, signal?: AbortSignal): Promise<PublicHostAddress> {
  if (!isPublicUrl(rawUrl)) throw refused('URL must target a public HTTP(S) host');
  const url = new URL(rawUrl);
  if (url.username || url.password) throw refused('URL must not contain embedded credentials');
  const host = url.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  if (signal?.aborted) throw refused('Request cancelled before public host resolution');
  const literal = isIP(host);
  if (literal) return checked(host, literal);
  let abort: (() => void) | undefined;
  try {
    const resolution = lookup(host, { all: true });
    // OS lookup cannot be cancelled, but the caller stops waiting and no late answer can dispatch I/O.
    const cancelled = new Promise<never>((_resolve, reject) => {
      if (!signal) return;
      abort = () => reject(refused('Request cancelled during public host resolution'));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
    const records = await Promise.race([resolution, cancelled]);
    if (records.length === 0) throw refused('Host did not resolve to any address');
    const addresses = records.map(record => checked(record.address, record.family));
    if (signal?.aborted) throw refused('Request cancelled during public host resolution');
    return addresses[0];
  } catch (error: unknown) {
    if (error instanceof BadRequestException) throw error;
    // Resolver errors can retain private hostnames; expose only the independent diagnostic.
    throw refused('Host could not be resolved to a public address');
  } finally { if (abort) signal?.removeEventListener('abort', abort); }
}
