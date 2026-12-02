import type { DataSourceConfig, DataSourceData } from '@vewport/shared-types';
import type { RenderOptions } from '../../types';

/**
 * P1c — shared live-data fetch used by BOTH the table widget (live mode) and
 * the chart widget. Calls the SSRF-guarded widget data proxy
 * (`<widgetsApiBaseUrl>/widgets/data/data-source`), which resolves a public
 * Google Sheets "Publish to web" CSV / public CSV / public JSON URL into a
 * normalized {@link DataSourceData} grid. The whole {@link DataSourceConfig}
 * rides as a single base64url `spec` param so JSON field-mappings (arrays)
 * survive the query string and the proxy can cache on `sha1(spec)`.
 *
 * Auth + base URL come from {@link RenderOptions} exactly like the weather /
 * RSS widgets — but the two hosts hit DIFFERENT, separately-guarded routes
 * (there is NO single guard chain that accepts both credential types):
 *  - Designer: user JWT → `/v1/widgets/data/*` (JwtAuthGuard + TenantGuard).
 *  - Player:   screen token → `/v1/player/widgets/data/*` (ScreenTokenGuard),
 *    org resolved from the paired screen (SECURITY.md I-12 / I-35).
 * Each host sets `widgetsApiBaseUrl` to its own prefix.
 */
function baseUrl(opts: RenderOptions): string {
  const raw = opts.widgetsApiBaseUrl ?? '/v1';
  return raw.replace(/\/+$/, '');
}

/** base64url-encode a UTF-8 string in browser and jsdom (no Node Buffer). */
export function encodeDataSourceSpec(spec: DataSourceConfig): string {
  const json = JSON.stringify(spec);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : // Last-resort fallback for an exotic runtime without btoa.
        binary;
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function fetchDataSource(
  opts: RenderOptions,
  dataSource: DataSourceConfig,
  signal: AbortSignal,
): Promise<DataSourceData> {
  // A saved (possibly authenticated) source is fetched by id — the proxy
  // resolves its URL + decrypted auth server-side. A public inline source
  // sends its base64 config as `spec`.
  const query = dataSource.dataSourceId
    ? `dataSourceId=${encodeURIComponent(dataSource.dataSourceId)}`
    : `spec=${encodeDataSourceSpec(dataSource)}`;
  const url = `${baseUrl(opts)}/widgets/data/data-source?${query}`;
  const auth = opts.getAuthHeaders?.() ?? {};
  const res = await fetch(url, { headers: auth, signal });
  if (!res.ok) {
    throw new Error(`Data source responded ${res.status}`);
  }
  const body = (await res.json()) as
    | { data?: DataSourceData }
    | DataSourceData;
  if ('data' in body && body.data) return body.data;
  return body as DataSourceData;
}

/**
 * Build the renderable grid for a data source. The proxy returns columns +
 * rows separately; charts/tables want a single grid with the header as row 0.
 */
export function dataSourceToGrid(data: DataSourceData): {
  grid: string[][];
  hasHeader: boolean;
} {
  const hasHeader = data.columns.length > 0;
  const grid = hasHeader ? [data.columns, ...data.rows] : data.rows;
  return { grid, hasHeader };
}
