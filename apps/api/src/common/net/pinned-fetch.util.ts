import { Logger } from '@nestjs/common';
import { Agent } from 'undici';
import type { PublicHostAddress } from './resolve-public-address.util';

const logger = new Logger('PinnedFetch');

/** A dedicated single-request dispatcher: no second DNS resolution or cross-request connection reuse. */
export function createPinnedDispatcher(rawUrl: string, address: PublicHostAddress): Agent {
  const hostname = new URL(rawUrl).hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  return new Agent({
    connections: 1, pipelining: 0,
    connect: {
      autoSelectFamily: false,
      lookup: (requested, options, callback) => {
        if (requested.toLowerCase() !== hostname) { callback(new Error('Pinned hostname mismatch'), '', address.family); return; }
        if (options.all) callback(null, [{ address: address.address, family: address.family }]);
        else callback(null, address.address, address.family);
      },
    },
  });
}

/** Retains the URL for Host/SNI/certificate checks. Explicit dispatcher overrides caller/global/proxy dispatchers. */
export async function pinnedFetch(rawUrl: string, init: RequestInit, address: PublicHostAddress): Promise<Response> {
  const dispatcher = createPinnedDispatcher(rawUrl, address);
  try {
    init.signal?.throwIfAborted();
    const headers = new Headers(init.headers); headers.delete('host');
    const request: RequestInit & { dispatcher: Agent } = { ...init, headers, redirect: 'manual', dispatcher };
    return await fetch(rawUrl, request);
  } finally {
    // close waits for the returned body to finish/cancel. Awaiting here would deadlock body consumption.
    void dispatcher.close().catch(() => logger.error('Pinned dispatcher close failed', new Error('Sanitized transport close failure').stack));
  }
}
