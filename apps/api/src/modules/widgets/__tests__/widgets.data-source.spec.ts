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
import type { DataSourceConfig } from '@vewport/shared-types';

import { WidgetsService } from '../widgets.service';
import { parseCsv } from '../util/parse-csv';

/** Minimal Redis fake — get/set only, mirroring the existing service spec. */
function makeRedis(): Redis {
  const store = new Map<string, string>();
  return {
    async get(key: string): Promise<string | null> {
      return store.get(key) ?? null;
    },
    async set(key: string, value: string): Promise<'OK'> {
      store.set(key, value);
      return 'OK';
    },
  } as unknown as Redis;
}

function encodeSpec(config: DataSourceConfig): string {
  return Buffer.from(JSON.stringify(config), 'utf8').toString('base64url');
}

interface FetchResponseShape {
  ok: boolean;
  status?: number;
  statusText?: string;
  headers?: { get: (name: string) => string | null };
  text: () => Promise<string>;
}

function mockFetch(response: FetchResponseShape): jest.Mock {
  const fn = jest.fn().mockResolvedValue({
    ok: response.ok,
    status: response.status ?? (response.ok ? 200 : 500),
    statusText: response.statusText ?? (response.ok ? 'OK' : 'Error'),
    headers: response.headers ?? { get: (): string | null => null },
    text: response.text,
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

describe('parseCsv (data-source proxy)', () => {
  it('parses quoted cells with embedded commas and newlines', () => {
    const grid = parseCsv('a,b\n"x,y","line1\nline2"\n1,2');
    expect(grid).toEqual([
      ['a', 'b'],
      ['x,y', 'line1\nline2'],
      ['1', '2'],
    ]);
  });

  it('unescapes doubled quotes inside a quoted cell', () => {
    const grid = parseCsv('h\n"she said ""hi"""');
    expect(grid).toEqual([['h'], ['she said "hi"']]);
  });

  it('handles CRLF line endings and strips a leading BOM', () => {
    const grid = parseCsv('﻿a,b\r\n1,2\r\n');
    expect(grid).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
});

describe('WidgetsService.getDataSource', () => {
  let service: WidgetsService;

  // The proxy now takes a resolved request; for a public inline spec the
  // service builds it via buildSpecRequest. This thin wrapper keeps the
  // existing spec-based assertions unchanged.
  const getDS = (spec: string) =>
    service.getDataSource(service.buildSpecRequest(spec));

  beforeEach(() => {
    service = new WidgetsService(makeRedis());
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('parses a CSV sheet into columns + rows (header split off)', async () => {
    mockFetch({ ok: true, text: async () => 'Name,Score\nAlice,42\nBob,37' });
    const data = await getDS(
      encodeSpec({
        kind: 'sheet',
        url: 'https://docs.google.com/spreadsheets/d/abc/pub?output=csv',
      }),
    );
    expect(data.columns).toEqual(['Name', 'Score']);
    expect(data.rows).toEqual([
      ['Alice', '42'],
      ['Bob', '37'],
    ]);
    expect(data.totalRows).toBe(2);
  });

  it('coerces a Google Sheets share URL to the gviz CSV export endpoint', async () => {
    const fetchFn = mockFetch({ ok: true, text: async () => 'a\n1' });
    await getDS(
      encodeSpec({
        kind: 'sheet',
        url: 'https://docs.google.com/spreadsheets/d/SHEET_ID/edit#gid=99',
      }),
    );
    const calledUrl = fetchFn.mock.calls[0]?.[0] as string;
    expect(calledUrl).toBe(
      'https://docs.google.com/spreadsheets/d/SHEET_ID/gviz/tq?tqx=out:csv&gid=99',
    );
  });

  it('maps a JSON array via rowsPath + field mapping', async () => {
    mockFetch({
      ok: true,
      text: async () =>
        JSON.stringify({
          data: {
            rows: [
              { city: 'NYC', temp: 20, ignore: 'x' },
              { city: 'LA', temp: 28, ignore: 'y' },
            ],
          },
        }),
    });
    const data = await getDS(
      encodeSpec({
        kind: 'json',
        url: 'https://api.example.com/weather.json',
        rowsPath: 'data.rows',
        fields: [
          { field: 'city', label: 'City' },
          { field: 'temp', label: 'Temp °C' },
        ],
      }),
    );
    expect(data.columns).toEqual(['City', 'Temp °C']);
    expect(data.rows).toEqual([
      ['NYC', '20'],
      ['LA', '28'],
    ]);
  });

  it('defaults JSON columns to the first object keys when no fields given', async () => {
    mockFetch({
      ok: true,
      text: async () => JSON.stringify([{ a: 1, b: 2 }, { a: 3, b: 4 }]),
    });
    const data = await getDS(
      encodeSpec({ kind: 'json', url: 'https://api.example.com/rows.json' }),
    );
    expect(data.columns).toEqual(['a', 'b']);
    expect(data.rows).toEqual([
      ['1', '2'],
      ['3', '4'],
    ]);
  });

  it('rejects a private-network URL (SSRF guard) before fetching', async () => {
    const fetchFn = mockFetch({ ok: true, text: async () => 'a\n1' });
    await expect(
      getDS(
        encodeSpec({ kind: 'csv', url: 'http://192.168.1.10/data.csv' }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('rejects a malformed spec (decoded in buildSpecRequest)', () => {
    expect(() => service.buildSpecRequest('not-base64-json!!')).toThrow(
      BadRequestException,
    );
  });

  it('maps an upstream non-200 to a 502', async () => {
    mockFetch({ ok: false, status: 404, statusText: 'Not Found', text: async () => '' });
    await expect(
      getDS(
        encodeSpec({ kind: 'csv', url: 'https://example.com/missing.csv' }),
      ),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('caps rows at the configured maxRows', async () => {
    mockFetch({
      ok: true,
      text: async () => 'h\n' + Array.from({ length: 50 }, (_, i) => i).join('\n'),
    });
    const data = await getDS(
      encodeSpec({ kind: 'csv', url: 'https://example.com/big.csv', maxRows: 10 }),
    );
    expect(data.rows.length).toBe(10);
    expect(data.totalRows).toBe(50);
  });
});
