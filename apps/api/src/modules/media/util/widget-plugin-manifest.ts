import {
  WIDGET_PLUGIN_API_VERSION,
  WIDGET_PLUGIN_DATA_KINDS,
  WIDGET_PLUGIN_PERMISSIONS,
  type WidgetPluginConfigField,
  type WidgetPluginDataKind,
  type WidgetPluginManifest,
  type WidgetPluginMode,
  type WidgetPluginPermission,
} from '@vewport/shared-types';

/**
 * Manifest validation for a widget-plugin bundle (ADR 183).
 *
 * This is DEFENSE-IN-DEPTH, not the primary control — the iframe sandbox +
 * per-frame no-egress CSP (SECURITY.md I-36) is what actually contains a plugin.
 * The point here is to (a) reject a bundle that is structurally not a plugin
 * before we store it, and (b) refuse a manifest that requests data kinds /
 * permissions outside the platform allowlist, so a plugin can never widen its
 * own reach through its manifest.
 *
 * Throws {@link ManifestValidationError} (message-only) on any problem; the
 * caller maps it to a 400.
 */

export class ManifestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestValidationError';
  }
}

const CONFIG_FIELD_TYPES = new Set([
  'text',
  'number',
  'boolean',
  'select',
  'color',
  'url',
]);

const MAX_CONFIG_FIELDS = 60;
const MAX_DIMENSION = 8192;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function fail(message: string): never {
  throw new ManifestValidationError(message);
}

function parseConfigField(raw: unknown, index: number): WidgetPluginConfigField {
  if (!isRecord(raw)) fail('configSchema[' + index + '] is not an object');
  if (!nonEmptyString(raw['key'])) fail('configSchema[' + index + '].key is required');
  if (!nonEmptyString(raw['label'])) fail('configSchema[' + index + '].label is required');
  const type = raw['type'];
  if (typeof type !== 'string' || !CONFIG_FIELD_TYPES.has(type)) {
    fail('configSchema[' + index + '].type is invalid');
  }
  const field: WidgetPluginConfigField = {
    key: (raw['key'] as string).trim(),
    label: (raw['label'] as string).trim(),
    type: type as WidgetPluginConfigField['type'],
  };
  const def = raw['default'];
  if (
    typeof def === 'string' ||
    typeof def === 'number' ||
    typeof def === 'boolean'
  ) {
    field.default = def;
  }
  if (raw['required'] === true) field.required = true;
  if (type === 'select') {
    const opts = raw['options'];
    if (!Array.isArray(opts) || opts.length === 0) {
      fail('configSchema[' + index + '] select field needs options');
    }
    field.options = opts.map((o, oi) => {
      if (!isRecord(o) || !nonEmptyString(o['value']) || !nonEmptyString(o['label'])) {
        fail('configSchema[' + index + '].options[' + oi + '] is invalid');
      }
      return {
        value: (o['value'] as string).trim(),
        label: (o['label'] as string).trim(),
      };
    });
  }
  return field;
}

/** Parse + validate a manifest.json buffer into a typed manifest. */
export function parseManifest(buffer: Buffer): WidgetPluginManifest {
  let json: unknown;
  try {
    json = JSON.parse(buffer.toString('utf8'));
  } catch {
    fail('manifest.json is not valid JSON');
  }
  if (!isRecord(json)) fail('manifest.json is not an object');

  if (json['apiVersion'] !== WIDGET_PLUGIN_API_VERSION) {
    fail('manifest.apiVersion must be ' + WIDGET_PLUGIN_API_VERSION);
  }
  if (!nonEmptyString(json['id'])) fail('manifest.id is required');
  if (!nonEmptyString(json['name'])) fail('manifest.name is required');
  if (!nonEmptyString(json['version'])) fail('manifest.version is required');

  const mode = json['mode'];
  if (mode !== 'sandboxed' && mode !== 'declarative') {
    fail("manifest.mode must be 'sandboxed' or 'declarative'");
  }

  const entry = json['entry'];
  if (mode === 'sandboxed' && !nonEmptyString(entry)) {
    fail('manifest.entry is required for a sandboxed plugin');
  }
  const entryPath =
    typeof entry === 'string' && entry.trim().length > 0
      ? entry.trim().replace(/\\/g, '/')
      : 'index.html';
  if (entryPath.startsWith('/') || entryPath.split('/').includes('..')) {
    fail('manifest.entry must be a relative path inside the bundle');
  }

  const size = json['size'];
  if (
    !isRecord(size) ||
    typeof size['w'] !== 'number' ||
    typeof size['h'] !== 'number' ||
    !Number.isFinite(size['w']) ||
    !Number.isFinite(size['h']) ||
    size['w'] <= 0 ||
    size['h'] <= 0 ||
    size['w'] > MAX_DIMENSION ||
    size['h'] > MAX_DIMENSION
  ) {
    fail('manifest.size must be { w, h } positive numbers within bounds');
  }

  const rawSchema = json['configSchema'];
  const schemaArray = Array.isArray(rawSchema) ? rawSchema : [];
  if (schemaArray.length > MAX_CONFIG_FIELDS) {
    fail('manifest.configSchema has too many fields');
  }
  const configSchema = schemaArray.map(parseConfigField);

  let dataNeeds: WidgetPluginDataKind[] | undefined;
  if (json['dataNeeds'] !== undefined) {
    if (!Array.isArray(json['dataNeeds'])) fail('manifest.dataNeeds must be an array');
    dataNeeds = json['dataNeeds'].map((d) => {
      if (
        typeof d !== 'string' ||
        !WIDGET_PLUGIN_DATA_KINDS.includes(d as WidgetPluginDataKind)
      ) {
        fail('manifest.dataNeeds contains an unsupported kind: ' + String(d));
      }
      return d as WidgetPluginDataKind;
    });
  }

  let permissions: WidgetPluginPermission[] | undefined;
  if (json['permissions'] !== undefined) {
    if (!Array.isArray(json['permissions'])) fail('manifest.permissions must be an array');
    permissions = json['permissions'].map((p) => {
      if (
        typeof p !== 'string' ||
        !WIDGET_PLUGIN_PERMISSIONS.includes(p as WidgetPluginPermission)
      ) {
        fail('manifest.permissions contains an unsupported permission: ' + String(p));
      }
      return p as WidgetPluginPermission;
    });
  }

  return {
    apiVersion: WIDGET_PLUGIN_API_VERSION,
    id: (json['id'] as string).trim(),
    name: (json['name'] as string).trim(),
    version: (json['version'] as string).trim(),
    entry: entryPath,
    size: { w: size['w'], h: size['h'] },
    mode: mode as WidgetPluginMode,
    configSchema,
    ...(dataNeeds ? { dataNeeds } : {}),
    ...(permissions ? { permissions } : {}),
  };
}

/** Content-type for an unpacked bundle asset, by extension (defense: no HTML→exec). */
export function bundleAssetContentType(path: string): string {
  const dot = path.lastIndexOf('.');
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : '';
  switch (ext) {
    case 'html':
    case 'htm':
      return 'text/html; charset=utf-8';
    case 'js':
    case 'mjs':
      return 'text/javascript; charset=utf-8';
    case 'css':
      return 'text/css; charset=utf-8';
    case 'json':
      return 'application/json; charset=utf-8';
    case 'svg':
      return 'image/svg+xml';
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'woff2':
      return 'font/woff2';
    case 'woff':
      return 'font/woff';
    case 'ttf':
      return 'font/ttf';
    case 'otf':
      return 'font/otf';
    default:
      return 'application/octet-stream';
  }
}
