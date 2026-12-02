import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import ICAL from 'ical.js';
import type Redis from 'ioredis';
import { parse as parseHtml } from 'node-html-parser';
import Parser from 'rss-parser';
import { createHash } from 'node:crypto';
import type {
  CalendarEventData,
  CalendarFeedData,
  DataSourceConfig,
  DataSourceData,
  DataSourceFieldMapping,
  DataSourceKind,
  FxRateData,
  RssFeedData,
  RssItem,
  SocialCardData,
  WeatherData,
} from '@vewport/shared-types';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import { assertHostResolvesPublic } from '../../common/net/assert-host-resolves-public';
import { readCappedText, safeFetch } from '../../common/net/safe-fetch';
import { extractFirstImage, htmlToText } from './util/html-to-text';
import { isPublicUrl } from './util/is-public-url';
import { parseCsv } from './util/parse-csv';
import { wmoLabel } from './util/wmo-labels';

/**
 * A resolved data-source fetch. `cacheKey` is a stable, secret-free string
 * (`spec:<base64>` for a public inline config, `ds:<id>` for a saved source);
 * `authHeader` carries the DECRYPTED credential for a saved authenticated
 * source and lives only inside the server-side fetch.
 */
export interface DataSourceFetchRequest {
  config: DataSourceConfig;
  cacheKey: string;
  authHeader?: { name: string; value: string };
}

const WEATHER_CACHE_TTL_S = 600;
const RSS_CACHE_TTL_S = 900;
const SOCIAL_CACHE_TTL_S = 3600;
const CALENDAR_CACHE_TTL_S = 900;
// FX reference rates publish once per weekday — a 1h cache is plenty and
// keeps us comfortably inside the free provider's fair-use limits.
const FX_CACHE_TTL_S = 3600;
const RSS_TIMEOUT_MS = 8000;
const WEATHER_TIMEOUT_MS = 8000;
const SOCIAL_TIMEOUT_MS = 10_000;
const CALENDAR_TIMEOUT_MS = 10_000;
const FX_TIMEOUT_MS = 8000;
// P1c live data sources — short cache so dashboards feel "live" without
// hammering the upstream (a screen refresh cadence floor of 15s on the
// renderer side keeps this comfortably warm).
const DATA_SOURCE_CACHE_TTL_S = 120;
const DATA_SOURCE_TIMEOUT_MS = 10_000;
const DATA_SOURCE_DEFAULT_ROWS = 100;
const DATA_SOURCE_MAX_ROWS = 1000;
const DATA_SOURCE_MAX_BYTES = 5 * 1024 * 1024; // 5 MB upstream-body cap
// Upstream-body cap for the social / calendar / RSS proxies, streamed and
// aborted the moment it is exceeded (readCappedText) so a hostile upstream
// cannot buffer an unbounded body into the api process.
const PROXY_MAX_BYTES = 5 * 1024 * 1024;
const SOCIAL_USER_AGENT =
  'VewportBot/1.0 (+https://vewport.com)';

interface OpenMeteoResponse {
  current?: {
    temperature_2m?: number;
    wind_speed_10m?: number;
    weather_code?: number;
    time?: string;
  };
}

interface FrankfurterResponse {
  amount?: number;
  base?: string;
  date?: string;
  rates?: Record<string, number>;
}

@Injectable()
export class WidgetsService {
  private readonly logger = new Logger(WidgetsService.name);
  private readonly rssParser = new Parser({
    timeout: RSS_TIMEOUT_MS,
    headers: { 'User-Agent': 'VewportBot-WidgetProxy/1.0 (+https://vewport.com)' },
  });

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async getWeather(
    latitude: number,
    longitude: number,
    units: 'metric' | 'imperial',
  ): Promise<WeatherData> {
    const key = `widgets:weather:${latitude.toFixed(4)}:${longitude.toFixed(4)}:${units}`;
    const cached = await this.redis.get(key);
    if (cached) {
      try {
        return JSON.parse(cached) as WeatherData;
      } catch {
        // Corrupt cache entry — fall through and re-fetch.
      }
    }

    const tempUnit = units === 'imperial' ? 'fahrenheit' : 'celsius';
    const windUnit = units === 'imperial' ? 'mph' : 'kmh';
    const url =
      `https://api.open-meteo.com/v1/forecast?` +
      `latitude=${latitude}&longitude=${longitude}` +
      `&current=temperature_2m,wind_speed_10m,weather_code` +
      `&temperature_unit=${tempUnit}&wind_speed_unit=${windUnit}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEATHER_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new BadGatewayException(
          `Open-Meteo responded ${res.status} ${res.statusText}`,
        );
      }
      const body = (await res.json()) as OpenMeteoResponse;
      const current = body.current ?? {};
      const weatherCode = current.weather_code ?? 0;
      const data: WeatherData = {
        temperature: current.temperature_2m ?? 0,
        windSpeed: current.wind_speed_10m ?? 0,
        weatherCode,
        weatherLabel: wmoLabel(weatherCode),
        observedAt: current.time ?? new Date().toISOString(),
        location: `${latitude.toFixed(2)},${longitude.toFixed(2)}`,
        units,
      };
      await this.redis.set(key, JSON.stringify(data), 'EX', WEATHER_CACHE_TTL_S);
      return data;
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        throw new BadGatewayException('Open-Meteo request timed out');
      }
      if (error instanceof BadGatewayException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`weather fetch failed: ${message}`);
      throw new BadGatewayException('Upstream weather provider error');
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Current exchange rate for a currency pair. Proxies the Frankfurter
   * reference-rate API (free, no key, ECB data) and caches per pair for
   * 1h. `rate` is how much `quote` one unit of `base` buys. An identity
   * pair short-circuits to 1 without an upstream call.
   */
  async getFxRate(baseRaw: string, quoteRaw: string): Promise<FxRateData> {
    const base = baseRaw.trim().toUpperCase();
    const quote = quoteRaw.trim().toUpperCase();

    if (base === quote) {
      return {
        base,
        quote,
        rate: 1,
        observedAt: new Date().toISOString().slice(0, 10),
      };
    }

    const key = `widgets:fx:${base}:${quote}`;
    const cached = await this.redis.get(key);
    if (cached) {
      try {
        return JSON.parse(cached) as FxRateData;
      } catch {
        // Corrupt cache entry — fall through and re-fetch.
      }
    }

    const url = `https://api.frankfurter.app/latest?from=${base}&to=${quote}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FX_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new BadGatewayException(
          `Frankfurter responded ${res.status} ${res.statusText}`,
        );
      }
      const body = (await res.json()) as FrankfurterResponse;
      const rate = body.rates?.[quote];
      if (typeof rate !== 'number' || !Number.isFinite(rate)) {
        throw new BadGatewayException(
          `No exchange rate available for ${base}/${quote}`,
        );
      }
      const data: FxRateData = {
        base,
        quote,
        rate,
        observedAt: body.date ?? new Date().toISOString().slice(0, 10),
      };
      await this.redis.set(key, JSON.stringify(data), 'EX', FX_CACHE_TTL_S);
      return data;
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        throw new BadGatewayException('Exchange-rate request timed out');
      }
      if (error instanceof BadGatewayException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`fx fetch failed ${base}/${quote}: ${message}`);
      throw new BadGatewayException('Upstream exchange-rate provider error');
    } finally {
      clearTimeout(timer);
    }
  }

  async getRssFeed(url: string): Promise<RssFeedData> {
    if (!isPublicUrl(url)) {
      throw new BadRequestException({
        code: 'RSS_PRIVATE_NETWORK_REJECTED',
        message:
          'Only public http(s) URLs are accepted. Private, loopback, and `.local` hosts are rejected.',
      });
    }
    await assertHostResolvesPublic(url);

    const key = `widgets:rss:${createHash('sha1').update(url).digest('hex')}`;
    const cached = await this.redis.get(key);
    if (cached) {
      try {
        return JSON.parse(cached) as RssFeedData;
      } catch {
        // fall through
      }
    }

    // Fetch via the SSRF-safe egress helper (per-hop revalidation, manual
    // redirects) and parse the STRING, instead of rss-parser's own parseURL —
    // which followed up to 5 redirects on its own socket with no re-validation,
    // making it a blind SSRF oracle for internal endpoints that emit XML.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RSS_TIMEOUT_MS);
    try {
      const res = await safeFetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'VewportBot-WidgetProxy/1.0 (+https://vewport.com)',
        },
      });
      if (!res.ok) {
        throw new BadGatewayException(
          `Upstream RSS feed responded ${res.status} ${res.statusText}`,
        );
      }
      const xml = await readCappedText(res, PROXY_MAX_BYTES);
      const feed = await this.rssParser.parseString(xml);
      const items: RssItem[] = (feed.items ?? []).slice(0, 20).map((item) => ({
        title: (item.title ?? '').trim(),
        link: item.link ?? '',
        snippet: htmlToText(item.contentSnippet ?? item.content ?? '', 240),
        pubDate: item.isoDate ?? item.pubDate ?? null,
        imageUrl: extractFirstImage(item.content ?? ''),
      }));
      const payload: RssFeedData = {
        feedTitle: feed.title ?? 'RSS Feed',
        feedUrl: url,
        items,
        fetchedAt: new Date().toISOString(),
      };
      await this.redis.set(key, JSON.stringify(payload), 'EX', RSS_CACHE_TTL_S);
      return payload;
    } catch (error) {
      // A BadRequest from the SSRF guard (private redirect target) must surface
      // as-is, not be masked as a generic upstream failure.
      if (error instanceof BadRequestException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`rss fetch failed url=${url} msg=${message}`);
      throw new BadGatewayException('Upstream RSS feed could not be retrieved');
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Scrape a public URL for OpenGraph / Twitter Card metadata and return a
   * structured `SocialCardData`. Guarded by the SSRF allow-list, wrapped in
   * a 10s timeout, and cached for 1h. The renderer lays out the card; this
   * endpoint never returns raw HTML to the client.
   */
  async getSocialCard(url: string): Promise<SocialCardData> {
    if (!isPublicUrl(url)) {
      throw new BadRequestException({
        code: 'SOCIAL_PRIVATE_NETWORK_REJECTED',
        message:
          'Only public http(s) URLs are accepted. Private, loopback, and `.local` hosts are rejected.',
      });
    }
    await assertHostResolvesPublic(url);

    const key = `widgets:social:${createHash('sha1').update(url).digest('hex')}`;
    try {
      const cached = await this.redis.get(key);
      if (cached) {
        try {
          return JSON.parse(cached) as SocialCardData;
        } catch {
          // fall through; corrupt cache entry
        }
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`social cache read failed: ${message}`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SOCIAL_TIMEOUT_MS);
    try {
      const res = await safeFetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': SOCIAL_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
        },
      });
      if (!res.ok) {
        throw new BadRequestException({
          code: 'SOCIAL_FETCH_FAILED',
          status: res.status,
          message: `Upstream responded ${res.status} ${res.statusText}`,
        });
      }
      const html = await readCappedText(res, PROXY_MAX_BYTES);
      const card = this.parseSocialCard(url, html);

      try {
        await this.redis.set(
          key,
          JSON.stringify(card),
          'EX',
          SOCIAL_CACHE_TTL_S,
        );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`social cache write failed: ${message}`);
      }

      return card;
    } catch (error: unknown) {
      if (error instanceof BadRequestException) throw error;
      if ((error as { name?: string }).name === 'AbortError') {
        throw new BadRequestException({
          code: 'SOCIAL_FETCH_FAILED',
          message: 'Upstream social URL request timed out',
        });
      }
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`social fetch failed url=${url} msg=${message}`);
      throw new BadRequestException({
        code: 'SOCIAL_FETCH_FAILED',
        message: 'Upstream social URL could not be retrieved',
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Fetch an iCalendar (.ics) feed, parse it via ical.js, filter to events
   * that are still relevant (by default: `start` now or later; when
   * `includeOngoing`, keep events that have started but not yet ended too),
   * sort ascending by start, and return the next `count` (1..20). 15 min
   * cache TTL — keyed separately per `includeOngoing` so the two views never
   * collide.
   */
  async getCalendarFeed(
    url: string,
    countRaw: number,
    includeOngoing = false,
  ): Promise<CalendarFeedData> {
    const count = Math.max(1, Math.min(20, Math.trunc(countRaw)));

    if (!isPublicUrl(url)) {
      throw new BadRequestException({
        code: 'CALENDAR_PRIVATE_NETWORK_REJECTED',
        message:
          'Only public http(s) URLs are accepted. Private, loopback, and `.local` hosts are rejected.',
      });
    }
    await assertHostResolvesPublic(url);

    const key = `widgets:calendar:${createHash('sha1').update(url).digest('hex')}:${count}:${includeOngoing ? 'o' : 'u'}`;
    try {
      const cached = await this.redis.get(key);
      if (cached) {
        try {
          return JSON.parse(cached) as CalendarFeedData;
        } catch {
          // fall through; corrupt cache entry
        }
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`calendar cache read failed: ${message}`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALENDAR_TIMEOUT_MS);
    try {
      const res = await safeFetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': SOCIAL_USER_AGENT,
          Accept: 'text/calendar,application/calendar,text/plain',
        },
      });
      if (!res.ok) {
        throw new BadRequestException({
          code: 'CALENDAR_FETCH_FAILED',
          status: res.status,
          message: `Upstream responded ${res.status} ${res.statusText}`,
        });
      }
      const text = await readCappedText(res, PROXY_MAX_BYTES);
      const events = this.parseCalendar(text);
      const now = Date.now();
      const upcoming = events
        .filter((e) => {
          const startTs = Date.parse(e.start);
          if (!Number.isFinite(startTs)) return false;
          if (includeOngoing) {
            // Keep anything that hasn't ended yet (ongoing OR upcoming). A
            // point event with no end is treated as ending at its start.
            const endTs = e.end ? Date.parse(e.end) : startTs;
            return (Number.isFinite(endTs) ? endTs : startTs) >= now;
          }
          return startTs >= now;
        })
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
        .slice(0, count);

      const payload: CalendarFeedData = {
        events: upcoming,
        fetchedAt: new Date().toISOString(),
        sourceUrl: url,
      };

      try {
        await this.redis.set(
          key,
          JSON.stringify(payload),
          'EX',
          CALENDAR_CACHE_TTL_S,
        );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`calendar cache write failed: ${message}`);
      }

      return payload;
    } catch (error: unknown) {
      if (error instanceof BadRequestException) throw error;
      if ((error as { name?: string }).name === 'AbortError') {
        throw new BadRequestException({
          code: 'CALENDAR_FETCH_FAILED',
          message: 'Upstream calendar request timed out',
        });
      }
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`calendar fetch failed url=${url} msg=${message}`);
      throw new BadRequestException({
        code: 'CALENDAR_FETCH_FAILED',
        message: 'Upstream calendar could not be retrieved',
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Build a fetch request for a PUBLIC inline spec (the base64 `DataSourceConfig`
   * passed by the renderer). No credential is involved — the cache key is the
   * spec itself.
   */
  buildSpecRequest(spec: string): DataSourceFetchRequest {
    return {
      config: this.decodeDataSourceSpec(spec),
      cacheKey: 'spec:' + spec,
    };
  }

  /**
   * P1c — resolve a live data source (Google Sheets "Publish to web" CSV /
   * public CSV / public JSON) into a normalized {@link DataSourceData} grid.
   * SSRF-guarded, timeout-wrapped, body-capped, cached on `sha1(cacheKey)`.
   *
   * Two callers:
   *  - PUBLIC inline spec (the renderer's base64 config) — no credential, the
   *    same posture as weather / FX / RSS.
   *  - A SAVED data source resolved by the controller (`DataSourcesService`),
   *    which supplies the effective config + a DECRYPTED `authHeader`. The
   *    secret lives only inside this server-side fetch — it is never in the
   *    cache key and never serialized to a client.
   */
  async getDataSource(req: DataSourceFetchRequest): Promise<DataSourceData> {
    const { config, authHeader } = req;
    const url =
      config.kind === 'sheet' ? coerceGoogleSheetCsvUrl(config.url) : config.url;

    if (!isPublicUrl(url)) {
      throw new BadRequestException({
        code: 'DATA_SOURCE_PRIVATE_NETWORK_REJECTED',
        message:
          'Only public http(s) URLs are accepted. Private, loopback, and `.local` hosts are rejected.',
      });
    }
    await assertHostResolvesPublic(url);

    const maxRows = clampInt(
      config.maxRows ?? DATA_SOURCE_DEFAULT_ROWS,
      1,
      DATA_SOURCE_MAX_ROWS,
    );

    const key = `widgets:datasource:${createHash('sha1').update(req.cacheKey).digest('hex')}`;
    try {
      const cached = await this.redis.get(key);
      if (cached) {
        try {
          return JSON.parse(cached) as DataSourceData;
        } catch {
          // fall through; corrupt cache entry
        }
      }
    } catch (error: unknown) {
      this.logger.warn(`data-source cache read failed: ${errMsg(error)}`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DATA_SOURCE_TIMEOUT_MS);
    try {
      const res = await safeFetch(
        url,
        {
          signal: controller.signal,
          headers: {
            'User-Agent': SOCIAL_USER_AGENT,
            Accept:
              config.kind === 'json'
                ? 'application/json, text/plain'
                : 'text/csv, text/plain, application/csv',
            // Managed-auth: inject the saved source's decrypted credential.
            ...(authHeader ? { [authHeader.name]: authHeader.value } : {}),
          },
        },
        // Strip the injected credential if a redirect crosses origin, so the
        // secret is never forwarded to an attacker-chosen redirect target.
        { stripOnCrossOriginRedirect: authHeader ? [authHeader.name] : [] },
      );
      if (!res.ok) {
        throw new BadGatewayException(
          `Upstream data source responded ${res.status} ${res.statusText}`,
        );
      }
      const body = await readCappedText(res, DATA_SOURCE_MAX_BYTES);
      const data =
        config.kind === 'json'
          ? this.parseJsonDataSource(body, config, maxRows)
          : this.parseCsvDataSource(body, config, maxRows);

      try {
        await this.redis.set(
          key,
          JSON.stringify(data),
          'EX',
          DATA_SOURCE_CACHE_TTL_S,
        );
      } catch (error: unknown) {
        this.logger.warn(`data-source cache write failed: ${errMsg(error)}`);
      }
      return data;
    } catch (error: unknown) {
      if (
        error instanceof BadRequestException ||
        error instanceof BadGatewayException
      ) {
        throw error;
      }
      if ((error as { name?: string }).name === 'AbortError') {
        throw new BadGatewayException('Data source request timed out');
      }
      this.logger.warn(`data-source fetch failed url=${url} msg=${errMsg(error)}`);
      throw new BadGatewayException('Upstream data source could not be retrieved');
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Decode + authoritatively validate the base64url JSON spec. Never trusts
   * the client beyond syntactic shape — bounds every field and rejects an
   * unknown `kind` so the fetch path can assume a well-formed config.
   */
  private decodeDataSourceSpec(spec: string): DataSourceConfig {
    let json: string;
    try {
      json = Buffer.from(spec, 'base64url').toString('utf8');
    } catch {
      throw new BadRequestException('Malformed data-source spec encoding');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new BadRequestException('Malformed data-source spec JSON');
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new BadRequestException('Data-source spec must be an object');
    }
    const obj = parsed as Record<string, unknown>;
    const kind = obj.kind;
    if (kind !== 'sheet' && kind !== 'csv' && kind !== 'json') {
      throw new BadRequestException('Data-source kind must be sheet | csv | json');
    }
    const url = obj.url;
    if (typeof url !== 'string' || url.length === 0 || url.length > 2048) {
      throw new BadRequestException('Data-source url is required (≤ 2048 chars)');
    }
    const config: DataSourceConfig = { kind: kind as DataSourceKind, url };
    if (typeof obj.rowsPath === 'string') {
      config.rowsPath = obj.rowsPath.slice(0, 256);
    }
    if (typeof obj.hasHeader === 'boolean') config.hasHeader = obj.hasHeader;
    if (typeof obj.maxRows === 'number' && Number.isFinite(obj.maxRows)) {
      config.maxRows = obj.maxRows;
    }
    if (Array.isArray(obj.fields)) {
      const fields: DataSourceFieldMapping[] = [];
      for (const raw of obj.fields.slice(0, 64)) {
        if (
          typeof raw === 'object' &&
          raw !== null &&
          typeof (raw as Record<string, unknown>).field === 'string'
        ) {
          const fld = raw as Record<string, unknown>;
          fields.push({
            field: String(fld.field).slice(0, 128),
            label:
              typeof fld.label === 'string'
                ? String(fld.label).slice(0, 128)
                : undefined,
          });
        }
      }
      config.fields = fields;
    }
    return config;
  }

  /** Parse a CSV/sheet body into a grid, splitting off the header row. */
  private parseCsvDataSource(
    text: string,
    config: DataSourceConfig,
    maxRows: number,
  ): DataSourceData {
    const grid = parseCsv(text);
    const hasHeader = config.hasHeader ?? true;
    let columns: string[] = [];
    let body: string[][] = grid;
    if (hasHeader && grid.length > 0) {
      columns = grid[0] ?? [];
      body = grid.slice(1);
    }
    return {
      columns,
      rows: body.slice(0, maxRows),
      fetchedAt: new Date().toISOString(),
      totalRows: body.length,
    };
  }

  /** Parse a JSON body into a grid via `rowsPath` + field mapping. */
  private parseJsonDataSource(
    text: string,
    config: DataSourceConfig,
    maxRows: number,
  ): DataSourceData {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new BadGatewayException(
        'Upstream data source did not return valid JSON',
      );
    }
    const arr = navigatePath(parsed, config.rowsPath);
    if (!Array.isArray(arr)) {
      throw new BadRequestException(
        config.rowsPath
          ? `rowsPath "${config.rowsPath}" did not resolve to an array`
          : 'JSON data source root is not an array — set rowsPath to the array field',
      );
    }
    const limited = arr.slice(0, maxRows);

    let fields: DataSourceFieldMapping[];
    if (config.fields && config.fields.length > 0) {
      fields = config.fields;
    } else {
      const firstObj = limited.find(
        (r) => typeof r === 'object' && r !== null && !Array.isArray(r),
      );
      fields = firstObj
        ? Object.keys(firstObj as Record<string, unknown>)
            .slice(0, 32)
            .map((field) => ({ field }))
        : [];
    }

    if (fields.length > 0) {
      const columns = fields.map((f) => f.label ?? f.field);
      const rows = limited.map((row) =>
        fields.map((f) =>
          stringifyCell((row as Record<string, unknown>)?.[f.field]),
        ),
      );
      return {
        columns,
        rows,
        fetchedAt: new Date().toISOString(),
        totalRows: arr.length,
      };
    }

    // No object fields — handle array-of-arrays or array-of-scalars.
    const rows = limited.map((row) =>
      Array.isArray(row) ? row.map(stringifyCell) : [stringifyCell(row)],
    );
    return {
      columns: [],
      rows,
      fetchedAt: new Date().toISOString(),
      totalRows: arr.length,
    };
  }

  private parseSocialCard(url: string, html: string): SocialCardData {
    const root = parseHtml(html, {
      lowerCaseTagName: false,
      comment: false,
      blockTextElements: {
        script: false,
        noscript: false,
        style: false,
        pre: true,
      },
    });

    const metaContent = (property: string): string | null => {
      const byProperty = root.querySelector(
        `meta[property="${property}"]`,
      );
      if (byProperty) {
        const c = byProperty.getAttribute('content');
        if (c && c.trim()) return c.trim();
      }
      const byName = root.querySelector(`meta[name="${property}"]`);
      if (byName) {
        const c = byName.getAttribute('content');
        if (c && c.trim()) return c.trim();
      }
      return null;
    };

    const ogTitle = metaContent('og:title');
    const fallbackTitle =
      root.querySelector('title')?.textContent?.trim() ?? null;
    const title = ogTitle ?? fallbackTitle;

    const rawDescription =
      metaContent('og:description') ?? metaContent('description');
    const description = rawDescription
      ? this.sanitiseMetaText(rawDescription)
      : null;

    const imageUrl = metaContent('og:image');
    const siteName = metaContent('og:site_name');
    const author =
      metaContent('author') ??
      metaContent('twitter:creator') ??
      metaContent('article:author');

    return {
      url,
      title,
      description,
      imageUrl,
      siteName,
      author,
      fetchedAt: new Date().toISOString(),
    };
  }

  /**
   * Defense-in-depth: strip any inline `<script>` or `<style>` content that
   * upstream sites may have smuggled into a meta description before we
   * echo it back to the renderer.
   */
  private sanitiseMetaText(text: string): string {
    return text
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private parseCalendar(text: string): CalendarEventData[] {
    const jcal = ICAL.parse(text);
    const vcal = new ICAL.Component(jcal);
    const vevents = vcal.getAllSubcomponents('vevent');
    const events: CalendarEventData[] = [];
    for (const vevent of vevents) {
      try {
        const event = new ICAL.Event(vevent);
        const startTime = event.startDate;
        if (!startTime) continue;
        const endTime = event.endDate;
        events.push({
          uid: event.uid ?? '',
          summary: event.summary ?? '',
          description: event.description ? String(event.description) : null,
          start: startTime.toJSDate().toISOString(),
          end: endTime ? endTime.toJSDate().toISOString() : null,
          location: event.location ? String(event.location) : null,
        });
      } catch {
        // Skip malformed events; keep parsing the rest.
        continue;
      }
    }
    return events;
  }
}

// ── P1c data-source helpers (module-private) ─────────────────────────────

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

/** Walk a dot-path (`"data.rows"`) into a parsed JSON value; `undefined` off-path. */
function navigatePath(root: unknown, path: string | undefined): unknown {
  if (!path || path.trim().length === 0) return root;
  let current: unknown = root;
  for (const segment of path.split('.')) {
    if (current && typeof current === 'object') {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Render a JSON cell value as a string (objects/arrays → compact JSON). */
function stringifyCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  return String(value);
}

/**
 * Best-effort coercion of a Google Sheets share/publish URL into a CSV export
 * URL the proxy can fetch. Leaves an already-CSV URL untouched; rewrites a
 * `/spreadsheets/d/<id>` link to the gviz CSV endpoint (honouring `gid`), and
 * a published `/pub` link to its `output=csv` form. A non-Sheets URL passes
 * through unchanged.
 */
function coerceGoogleSheetCsvUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return raw;
  }
  if (u.hostname.toLowerCase() !== 'docs.google.com') return raw;
  if (u.searchParams.get('output') === 'csv' || /tqx=out:csv/.test(u.search)) {
    return raw;
  }
  const m = u.pathname.match(/^\/spreadsheets\/d\/([^/]+)/);
  if (m) {
    const id = m[1];
    const gid =
      u.searchParams.get('gid') ?? u.hash.match(/gid=(\d+)/)?.[1] ?? null;
    const gidPart = gid ? `&gid=${gid}` : '';
    return `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv${gidPart}`;
  }
  if (/\/pub(html)?$/.test(u.pathname.replace(/\/+$/, ''))) {
    u.searchParams.set('output', 'csv');
    return u.toString();
  }
  return raw;
}

