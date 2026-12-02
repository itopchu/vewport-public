import 'reflect-metadata';
// Keep this unit test hermetic: the SSRF DNS-resolution guard
// (assertHostResolvesPublic) would otherwise do a real lookup on the synthetic
// test hosts. The static isPublicUrl gate still runs against the literal URL,
// so private-host rejection tests remain meaningful.
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
}));
import { BadGatewayException, BadRequestException } from '@nestjs/common';
import type Redis from 'ioredis';
import type {
  CalendarFeedData,
  FxRateData,
  SocialCardData,
} from '@vewport/shared-types';

import { WidgetsService } from '../widgets.service';

/**
 * Minimal Redis fake — we only exercise `get` and `set('key', value, 'EX', ttl)`
 * across the social + calendar code paths. All other Redis features are
 * irrelevant to this service's behaviour.
 */
interface FakeRedis {
  store: Map<string, string>;
  gets: string[];
  sets: Array<{ key: string; value: string; ttl: number }>;
  redis: Redis;
}

function makeRedis(): FakeRedis {
  const store = new Map<string, string>();
  const gets: string[] = [];
  const sets: Array<{ key: string; value: string; ttl: number }> = [];
  const fake = {
    async get(key: string): Promise<string | null> {
      gets.push(key);
      return store.get(key) ?? null;
    },
    async set(
      key: string,
      value: string,
      _mode: 'EX',
      ttl: number,
    ): Promise<'OK'> {
      sets.push({ key, value, ttl });
      store.set(key, value);
      return 'OK';
    },
  } as unknown as Redis;
  return { store, gets, sets, redis: fake };
}

const ICS_FIXTURE = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Vewport//Fixture//EN',
  'BEGIN:VEVENT',
  'UID:past-event-1',
  'SUMMARY:Past Event',
  'DTSTART:20200101T100000Z',
  'DTEND:20200101T110000Z',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:future-event-1',
  'SUMMARY:Future Event 1',
  'DESCRIPTION:First upcoming',
  'LOCATION:Istanbul',
  'DTSTART:20990315T090000Z',
  'DTEND:20990315T100000Z',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:future-event-2',
  'SUMMARY:Future Event 2',
  'DTSTART:20990220T140000Z',
  'DTEND:20990220T150000Z',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

const SOCIAL_HTML = `
<!doctype html>
<html>
  <head>
    <title>Fallback Title</title>
    <meta property="og:title" content="Welcome Post" />
    <meta property="og:description" content="A short description" />
    <meta property="og:image" content="https://example.com/og.png" />
    <meta property="og:site_name" content="Example" />
    <meta name="twitter:creator" content="@example" />
  </head>
  <body>content</body>
</html>
`;

function mockFetch(impl: (url: string, init?: RequestInit) => Response | Promise<Response>): () => void {
  const original = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = impl as unknown as typeof fetch;
  return () => {
    (globalThis as { fetch: unknown }).fetch = original;
  };
}

function buildService(redis: Redis): WidgetsService {
  return new WidgetsService(redis);
}

describe('WidgetsService — getSocialCard', () => {
  it('returns a SocialCardData parsed from upstream OpenGraph tags', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    const restore = mockFetch(async () =>
      new Response(SOCIAL_HTML, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    try {
      const result: SocialCardData = await svc.getSocialCard('https://example.com/post');
      expect(result.title).toBe('Welcome Post');
      expect(result.description).toBe('A short description');
      expect(result.imageUrl).toBe('https://example.com/og.png');
      expect(result.siteName).toBe('Example');
      expect(result.author).toBe('@example');
      expect(result.url).toBe('https://example.com/post');
      expect(typeof result.fetchedAt).toBe('string');
      // Cache write happened once.
      expect(fake.sets).toHaveLength(1);
      expect(fake.sets[0]?.ttl).toBe(3600);
    } finally {
      restore();
    }
  });

  it('throws SOCIAL_FETCH_FAILED BadRequest when upstream returns non-2xx', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    const restore = mockFetch(async () =>
      new Response('Not Found', { status: 404 }),
    );
    try {
      await expect(svc.getSocialCard('https://example.com/missing')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SOCIAL_FETCH_FAILED', status: 404 }),
      });
    } finally {
      restore();
    }
  });

  it('throws SOCIAL_PRIVATE_NETWORK_REJECTED BadRequest for private URL', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    let fetchCalls = 0;
    const restore = mockFetch(async () => {
      fetchCalls += 1;
      return new Response('', { status: 200 });
    });
    try {
      await expect(svc.getSocialCard('http://127.0.0.1/admin')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(svc.getSocialCard('http://127.0.0.1/admin')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SOCIAL_PRIVATE_NETWORK_REJECTED' }),
      });
      // SSRF guard runs before any outbound fetch.
      expect(fetchCalls).toBe(0);
    } finally {
      restore();
    }
  });
});

describe('WidgetsService — getCalendarFeed', () => {
  it('returns only upcoming events sorted ascending by start', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    const restore = mockFetch(async () =>
      new Response(ICS_FIXTURE, {
        status: 200,
        headers: { 'content-type': 'text/calendar' },
      }),
    );
    try {
      const result: CalendarFeedData = await svc.getCalendarFeed(
        'https://cal.example.com/public.ics',
        5,
      );
      expect(result.events).toHaveLength(2);
      expect(result.events[0]?.uid).toBe('future-event-2');
      expect(result.events[1]?.uid).toBe('future-event-1');
      expect(Date.parse(result.events[0]!.start)).toBeLessThan(
        Date.parse(result.events[1]!.start),
      );
      expect(result.events[1]?.location).toBe('Istanbul');
      expect(result.sourceUrl).toBe('https://cal.example.com/public.ics');
      expect(fake.sets).toHaveLength(1);
      expect(fake.sets[0]?.ttl).toBe(900);
    } finally {
      restore();
    }
  });

  it('throws CALENDAR_PRIVATE_NETWORK_REJECTED for a private network URL', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    let fetchCalls = 0;
    const restore = mockFetch(async () => {
      fetchCalls += 1;
      return new Response('', { status: 200 });
    });
    try {
      await expect(
        svc.getCalendarFeed('http://10.0.0.5/cal.ics', 3),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CALENDAR_PRIVATE_NETWORK_REJECTED' }),
      });
      expect(fetchCalls).toBe(0);
    } finally {
      restore();
    }
  });

  it('clamps count to 20 even when the caller requests more', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    const restore = mockFetch(async () =>
      new Response(ICS_FIXTURE, {
        status: 200,
        headers: { 'content-type': 'text/calendar' },
      }),
    );
    try {
      await svc.getCalendarFeed('https://cal.example.com/public.ics', 500);
      // Cache key includes the clamped count (20) and the view suffix ('u' =
      // upcoming-only) so subsequent identical calls hit the cache.
      expect(fake.sets[0]?.key.endsWith(':20:u')).toBe(true);
    } finally {
      restore();
    }
  });

  it('keys the ongoing+upcoming view separately from upcoming-only', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    const restore = mockFetch(async () =>
      new Response(ICS_FIXTURE, {
        status: 200,
        headers: { 'content-type': 'text/calendar' },
      }),
    );
    try {
      await svc.getCalendarFeed('https://cal.example.com/public.ics', 5, true);
      // 'o' = ongoing+upcoming — a distinct cache key from the 'u' view so the
      // door-panel read never serves the upcoming-only payload (or vice versa).
      expect(fake.sets[0]?.key.endsWith(':5:o')).toBe(true);
    } finally {
      restore();
    }
  });
});

describe('WidgetsService — getFxRate', () => {
  it('returns the rate parsed from the provider and caches it for 1h', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    const restore = mockFetch(async () =>
      new Response(
        JSON.stringify({ base: 'USD', date: '2026-05-21', rates: { EUR: 0.9234 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    try {
      const result: FxRateData = await svc.getFxRate('usd', 'eur');
      expect(result.base).toBe('USD');
      expect(result.quote).toBe('EUR');
      expect(result.rate).toBe(0.9234);
      expect(result.observedAt).toBe('2026-05-21');
      expect(fake.sets).toHaveLength(1);
      expect(fake.sets[0]?.ttl).toBe(3600);
      expect(fake.sets[0]?.key).toBe('widgets:fx:USD:EUR');
    } finally {
      restore();
    }
  });

  it('short-circuits an identity pair to rate 1 with no upstream call', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    let fetchCalls = 0;
    const restore = mockFetch(async () => {
      fetchCalls += 1;
      return new Response('', { status: 200 });
    });
    try {
      const result = await svc.getFxRate('EUR', 'eur');
      expect(result.rate).toBe(1);
      expect(result.base).toBe('EUR');
      expect(result.quote).toBe('EUR');
      expect(fetchCalls).toBe(0);
    } finally {
      restore();
    }
  });

  it('throws BadGateway when the provider has no rate for the pair', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    const restore = mockFetch(async () =>
      new Response(JSON.stringify({ base: 'USD', date: '2026-05-21', rates: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    try {
      await expect(svc.getFxRate('USD', 'XXX')).rejects.toBeInstanceOf(
        BadGatewayException,
      );
    } finally {
      restore();
    }
  });

  it('serves a cached rate without a second upstream call', async () => {
    const fake = makeRedis();
    const svc = buildService(fake.redis);
    let fetchCalls = 0;
    const restore = mockFetch(async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({ base: 'GBP', date: '2026-05-21', rates: { JPY: 191.4 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    try {
      await svc.getFxRate('GBP', 'JPY');
      const second = await svc.getFxRate('GBP', 'JPY');
      expect(second.rate).toBe(191.4);
      expect(fetchCalls).toBe(1);
    } finally {
      restore();
    }
  });
});
