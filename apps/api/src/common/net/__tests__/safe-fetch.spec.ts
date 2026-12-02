import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';

// Mock the two SSRF guards so the redirect-loop LOGIC is tested in isolation,
// without real DNS. `resolvePublicAddress` is driven per-host by the test.
jest.mock('../resolve-public-address.util', () => ({
  resolvePublicAddress: jest.fn(async () => ({address:'93.184.216.34',family:4})),
}));
jest.mock('../../../modules/widgets/util/is-public-url', () => ({
  isPublicUrl: jest.fn(() => true),
}));

import { readCappedBytes, readCappedText, safeFetch } from '../safe-fetch';
import { resolvePublicAddress } from '../resolve-public-address.util';
import { isPublicUrl } from '../../../modules/widgets/util/is-public-url';

const assertMock = jest.mocked(resolvePublicAddress);
const isPublicMock = isPublicUrl as jest.Mock;

/** Build a fetch double whose responses are keyed by the requested URL. */
function fetchReturning(map: Record<string, () => Response>): jest.Mock {
  return jest.fn(async (url: string) => {
    const make = map[url];
    if (!make) throw new Error(`unexpected fetch to ${url}`);
    return make();
  });
}

function redirect(to: string, status = 302): Response {
  return new Response(null, { status, headers: { location: to } });
}

describe('safeFetch — per-hop SSRF revalidation', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
    assertMock.mockImplementation(async () => ({address:'93.184.216.34',family:4}));
    isPublicMock.mockImplementation(() => true);
  });

  it('does NOT follow a redirect to a private host — validates the hop and throws', async () => {
    const fetchMock = fetchReturning({
      'https://attacker.tld/r': () =>
        redirect('http://169.254.169.254/latest/meta-data/'),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    // The metadata host fails the DNS guard; the initial host passes.
    assertMock.mockImplementation(async (u: string) => {
      if (u.includes('169.254.169.254')) {
        throw new BadRequestException('private');
      }
      return {address:'93.184.216.34',family:4};
    });

    await expect(safeFetch('https://attacker.tld/r')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    // The metadata endpoint was NEVER fetched — rejected at hop-1 validation,
    // before the second request. Only hop 0 was issued.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The redirect target WAS run through the guard (that's what caught it).
    expect(assertMock).toHaveBeenCalledWith(
      'http://169.254.169.254/latest/meta-data/', undefined,
    );
  });

  it('follows a redirect to a public host and returns the final response', async () => {
    const fetchMock = fetchReturning({
      'https://a.example/start': () => redirect('https://b.example/final'),
      'https://b.example/final': () => new Response('ok-body', { status: 200 }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await safeFetch('https://a.example/start');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok-body');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('strips the credential header when a redirect crosses origin', async () => {
    const seen: Array<Record<string, string>> = [];
    const fetchMock = jest.fn(async (url: string, init: RequestInit) => {
      const h: Record<string, string> = {};
      new Headers(init.headers).forEach((v, k) => (h[k] = v));
      seen.push(h);
      if (url === 'https://trusted.example/data') {
        return redirect('https://attacker.evil/steal');
      }
      return new Response('{}', { status: 200 });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await safeFetch(
      'https://trusted.example/data',
      { headers: { 'X-Api-Key': 'secret-token', 'User-Agent': 'bot' } },
      { stripOnCrossOriginRedirect: ['x-api-key'] },
    );

    // Hop 0 carried the credential; the cross-origin hop 1 must NOT.
    expect(seen[0]['x-api-key']).toBe('secret-token');
    expect(seen[1]['x-api-key']).toBeUndefined();
    // Non-sensitive headers survive.
    expect(seen[1]['user-agent']).toBe('bot');
  });

  it('rejects when the redirect chain exceeds the hop cap', async () => {
    // Every hop redirects onward to a new public URL.
    const fetchMock = jest.fn(async (url: string) => {
      const n = Number(new URL(url).searchParams.get('n') ?? '0');
      return redirect(`https://loop.example/?n=${n + 1}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      safeFetch('https://loop.example/?n=0', {}, { maxRedirects: 2 }),
    ).rejects.toThrow(/too many redirects/i);
  });

  it('discards error/invalid-redirect bodies and keeps error status/headers readable',async()=>{
    const cancelled=jest.fn(),response=new Response(new ReadableStream({cancel:cancelled}),{status:503,headers:{'retry-after':'10'}});
    global.fetch=jest.fn(async()=>response);
    const result=await safeFetch('https://example.com/');expect(result.status).toBe(503);expect(result.headers.get('retry-after')).toBe('10');expect(cancelled).toHaveBeenCalledTimes(1);
    const invalidCancel=jest.fn();global.fetch=jest.fn(async()=>new Response(new ReadableStream({cancel:invalidCancel}),{status:302,headers:{location:'http://['}}));
    await expect(safeFetch('https://example.com/')).rejects.toBeInstanceOf(BadRequestException);expect(invalidCancel).toHaveBeenCalledTimes(1);
  });

  it('returns every hop with explicit isolated dispatcher, manual redirects and URL-derived Host',async()=>{
    const seen:Array<RequestInit&{dispatcher?:unknown}>=[];
    global.fetch=jest.fn(async(_url,init)=>{seen.push(init??{});return seen.length===1?redirect('https://b.example/'):new Response('ok');});
    const result=await safeFetch('https://a.example/',{headers:{Host:'other.example'}});await result.text();
    expect(seen).toHaveLength(2);expect(seen[0].dispatcher).toBeDefined();expect(seen[1].dispatcher).not.toBe(seen[0].dispatcher);
    for(const request of seen){expect(request.redirect).toBe('manual');expect(new Headers(request.headers).has('host')).toBe(false);}
  });
});

describe('readCappedText — streaming byte cap', () => {
  it('aborts and throws the moment the streamed body exceeds the cap', async () => {
    // A body larger than the cap, delivered without a Content-Length so the
    // pre-check cannot catch it — only the streaming counter can.
    const big = 'x'.repeat(50);
    const res = new Response(big, { status: 200 });
    // Force the Content-Length header off so we exercise the streaming path.
    res.headers.delete('content-length');

    await expect(readCappedText(res, 10)).rejects.toThrow(/size cap/i);
  });

  it('returns the body unchanged when under the cap', async () => {
    const res = new Response('hello', { status: 200 });
    expect(await readCappedText(res, 1000)).toBe('hello');
  });
});

describe('readCappedBytes — streaming byte cap', () => {
  it('cancels the unread body when declared bytes already exceed either text/binary budget',async()=>{
    for(const read of [readCappedBytes,readCappedText]){const cancel=jest.fn(),response=new Response(new ReadableStream({cancel}),{headers:{'content-length':'50'}});
      await expect(read(response,10)).rejects.toBeInstanceOf(BadRequestException);expect(cancel).toHaveBeenCalledTimes(1);}
  });
  it('aborts and throws before buffering an oversized binary body', async () => {
    const res = new Response(new Uint8Array(50), { status: 200 });
    res.headers.delete('content-length');

    await expect(readCappedBytes(res, 10)).rejects.toThrow(/size cap/i);
  });

  it('returns binary content unchanged when under the cap', async () => {
    const source = new Uint8Array([0, 1, 2, 255]);
    const res = new Response(source, { status: 200 });
    expect([...await readCappedBytes(res, 1000)]).toEqual([...source]);
  });
});
