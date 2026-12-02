'use client';

import { useEffect, useState } from 'react';
import { notify } from '@/lib/notify';
import type {
  DataSourceConfig,
  DataSourceFieldMapping,
  SavedDataSourceSummary,
} from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { Switch } from '@/components/shared/switch';
import { Textarea } from '@/components/shared/textarea';
import {
  createSavedDataSource,
  listSavedDataSources,
} from '@/lib/data-sources-api';
import { formatErrorMessage } from '@/lib/utils';
import { NumberInput } from './NumberInput';
import { FieldRow } from './PropertySection';

/**
 * P1c — shared "Live data source" sub-form. Used by BOTH the table widget and
 * the chart widget property editors (Rule 14 — one shared control, not a fork).
 * Two source modes:
 *  - **Public URL** — an inline Google Sheets / CSV / JSON public URL.
 *  - **Saved source** — pick from the org's `data_sources` registry (which can
 *    be authenticated; the secret stays server-side). A compact "New saved
 *    source" form creates one in-context.
 */

interface DataSourceFieldsProps {
  dataSource: DataSourceConfig | undefined;
  refreshMs: number | undefined;
  onDataSourceChange: (next: DataSourceConfig | undefined) => void;
  onRefreshChange: (ms: number) => void;
  idPrefix: string;
}

const REFRESH_OPTIONS: Array<{ label: string; ms: number }> = [
  { label: 'Every minute', ms: 60_000 },
  { label: 'Every 5 minutes', ms: 300_000 },
  { label: 'Every 15 minutes', ms: 900_000 },
  { label: 'Every 30 minutes', ms: 1_800_000 },
  { label: 'Every hour', ms: 3_600_000 },
];

const DEFAULT_INLINE: DataSourceConfig = {
  kind: 'sheet',
  url: '',
  hasHeader: true,
  maxRows: 100,
};

function fieldsToText(fields: DataSourceFieldMapping[] | undefined): string {
  if (!fields || fields.length === 0) return '';
  return fields
    .map((f) => (f.label ? `${f.field}:${f.label}` : f.field))
    .join('\n');
}

function textToFields(text: string): DataSourceFieldMapping[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const idx = line.indexOf(':');
      if (idx === -1) return { field: line };
      return {
        field: line.slice(0, idx).trim(),
        label: line.slice(idx + 1).trim() || undefined,
      };
    })
    .filter((f) => f.field.length > 0);
}

export function DataSourceFields({
  dataSource,
  refreshMs,
  onDataSourceChange,
  onRefreshChange,
  idPrefix,
}: DataSourceFieldsProps): JSX.Element {
  const live = Boolean(dataSource);
  const savedMode = dataSource?.dataSourceId !== undefined;

  const [sources, setSources] = useState<SavedDataSourceSummary[]>([]);
  const [creating, setCreating] = useState(false);

  // Load the registry when the saved-source mode is active.
  useEffect(() => {
    if (!savedMode) return;
    let cancelled = false;
    listSavedDataSources()
      .then((list) => {
        if (!cancelled) setSources(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [savedMode]);

  const patch = (next: Partial<DataSourceConfig>): void => {
    onDataSourceChange({ ...(dataSource ?? DEFAULT_INLINE), ...next });
  };

  const urlTrimmed = (dataSource?.url ?? '').trim();
  const urlIsInsecure =
    urlTrimmed.length > 0 && !/^https:\/\//i.test(urlTrimmed);

  return (
    <div className="space-y-2">
      <FieldRow label="Live data">
        <Switch
          checked={live}
          onCheckedChange={(on) =>
            onDataSourceChange(on ? DEFAULT_INLINE : undefined)
          }
          label="Use a live data source"
          data-testid={`${idPrefix}-live-toggle`}
        />
      </FieldRow>

      {live && dataSource && (
        <div className="space-y-2 rounded-md border border-[color:var(--border-1)] p-2">
          <FieldRow label="Source">
            <Select
              value={savedMode ? 'saved' : 'inline'}
              onChange={(e) =>
                onDataSourceChange(
                  e.target.value === 'saved'
                    ? { ...DEFAULT_INLINE, kind: dataSource.kind, dataSourceId: '' }
                    : { ...DEFAULT_INLINE, kind: dataSource.kind },
                )
              }
              className="h-8 text-xs"
              data-testid={`${idPrefix}-mode`}
            >
              <option value="inline">Public URL</option>
              <option value="saved">Saved source (managed auth)</option>
            </Select>
          </FieldRow>

          {savedMode ? (
            <SavedSourcePicker
              idPrefix={idPrefix}
              sources={sources}
              selectedId={dataSource.dataSourceId ?? ''}
              creating={creating}
              onSelect={(src) =>
                patch({ dataSourceId: src.id, kind: src.kind, url: src.url })
              }
              onToggleCreate={() => setCreating((v) => !v)}
              onCreated={(created) => {
                setSources((prev) => [created, ...prev]);
                setCreating(false);
                patch({
                  dataSourceId: created.id,
                  kind: created.kind,
                  url: created.url,
                });
              }}
            />
          ) : (
            <InlineSourceFields
              idPrefix={idPrefix}
              dataSource={dataSource}
              urlIsInsecure={urlIsInsecure}
              patch={patch}
            />
          )}

          <FieldRow label="Refresh">
            <Select
              value={String(refreshMs ?? 300_000)}
              onChange={(e) => onRefreshChange(Number(e.target.value))}
              className="h-8 text-xs"
              data-testid={`${idPrefix}-refresh`}
            >
              {REFRESH_OPTIONS.map((opt) => (
                <option key={opt.ms} value={opt.ms}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </FieldRow>
        </div>
      )}
    </div>
  );
}

function InlineSourceFields({
  idPrefix,
  dataSource,
  urlIsInsecure,
  patch,
}: {
  idPrefix: string;
  dataSource: DataSourceConfig;
  urlIsInsecure: boolean;
  patch: (next: Partial<DataSourceConfig>) => void;
}): JSX.Element {
  return (
    <>
      <FieldRow label="Type">
        <Select
          value={dataSource.kind}
          onChange={(e) =>
            patch({ kind: e.target.value as DataSourceConfig['kind'] })
          }
          className="h-8 text-xs"
          data-testid={`${idPrefix}-kind`}
        >
          <option value="sheet">Google Sheet (CSV)</option>
          <option value="csv">CSV URL</option>
          <option value="json">JSON URL</option>
        </Select>
      </FieldRow>

      <FieldRow label="URL">
        <Input
          value={dataSource.url}
          onChange={(e) => patch({ url: e.target.value })}
          placeholder={
            dataSource.kind === 'json'
              ? 'https://api.example.com/data.json'
              : 'https://docs.google.com/spreadsheets/d/.../pub?output=csv'
          }
          className="h-8 font-mono text-xs"
          error={urlIsInsecure}
          data-testid={`${idPrefix}-url`}
        />
      </FieldRow>
      {urlIsInsecure && (
        <p className="pl-[5rem] text-2xs text-status-warning">
          URL should start with https:// for secure fetches.
        </p>
      )}

      {dataSource.kind === 'json' ? (
        <>
          <FieldRow label="Rows path">
            <Input
              value={dataSource.rowsPath ?? ''}
              onChange={(e) => patch({ rowsPath: e.target.value || undefined })}
              placeholder="data.rows (blank = root array)"
              className="h-8 font-mono text-xs"
              data-testid={`${idPrefix}-rows-path`}
            />
          </FieldRow>
          <div className="space-y-1">
            <label
              htmlFor={`${idPrefix}-fields`}
              className="text-2xs text-[color:var(--text-3)]"
            >
              Fields — one per line, <code>field</code> or{' '}
              <code>field:Column label</code> (blank = all keys)
            </label>
            <Textarea
              id={`${idPrefix}-fields`}
              value={fieldsToText(dataSource.fields)}
              onChange={(e) =>
                patch({
                  fields: e.target.value.trim()
                    ? textToFields(e.target.value)
                    : undefined,
                })
              }
              rows={4}
              spellCheck={false}
              className="font-mono text-xs"
              data-testid={`${idPrefix}-fields`}
            />
          </div>
        </>
      ) : (
        <FieldRow label="Header row">
          <input
            type="checkbox"
            checked={dataSource.hasHeader ?? true}
            onChange={(e) => patch({ hasHeader: e.target.checked })}
            className="h-4 w-4 rounded border border-border bg-bg-tertiary accent-accent-primary"
            data-testid={`${idPrefix}-has-header`}
          />
        </FieldRow>
      )}

      <FieldRow label="Max rows">
        <NumberInput
          value={dataSource.maxRows ?? 100}
          onCommit={(v) =>
            patch({ maxRows: Math.max(1, Math.min(1000, Math.trunc(v))) })
          }
          min={1}
          max={1000}
          data-testid={`${idPrefix}-max-rows`}
        />
      </FieldRow>
    </>
  );
}

function SavedSourcePicker({
  idPrefix,
  sources,
  selectedId,
  creating,
  onSelect,
  onToggleCreate,
  onCreated,
}: {
  idPrefix: string;
  sources: SavedDataSourceSummary[];
  selectedId: string;
  creating: boolean;
  onSelect: (src: SavedDataSourceSummary) => void;
  onToggleCreate: () => void;
  onCreated: (created: SavedDataSourceSummary) => void;
}): JSX.Element {
  return (
    <div className="space-y-2">
      <FieldRow label="Saved source">
        <Select
          value={selectedId}
          onChange={(e) => {
            const src = sources.find((s) => s.id === e.target.value);
            if (src) onSelect(src);
          }}
          className="h-8 text-xs"
          data-testid={`${idPrefix}-saved-select`}
        >
          <option value="">Choose…</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.hasSecret ? ' 🔒' : ''}
            </option>
          ))}
        </Select>
      </FieldRow>
      <button
        type="button"
        onClick={onToggleCreate}
        className="pl-[5rem] text-2xs text-[color:var(--accent-text)] hover:underline"
        data-testid={`${idPrefix}-new-saved`}
      >
        {creating ? 'Cancel' : '+ New saved source'}
      </button>
      {creating && (
        <CreateSavedSourceForm idPrefix={idPrefix} onCreated={onCreated} />
      )}
    </div>
  );
}

function CreateSavedSourceForm({
  idPrefix,
  onCreated,
}: {
  idPrefix: string;
  onCreated: (created: SavedDataSourceSummary) => void;
}): JSX.Element {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'sheet' | 'csv' | 'json'>('json');
  const [url, setUrl] = useState('');
  const [authType, setAuthType] = useState<'none' | 'bearer' | 'header'>('none');
  const [headerName, setHeaderName] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      const created = await createSavedDataSource({
        name: name.trim(),
        kind,
        url: url.trim(),
        authType,
        ...(authType === 'header' ? { authHeaderName: headerName.trim() } : {}),
        ...(authType !== 'none' ? { secret } : {}),
      });
      notify.success(`Saved data source "${created.name}".`);
      onCreated(created);
    } catch (err: unknown) {
      notify.error(formatErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] p-2">
      <FieldRow label="Name">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="h-8 text-xs"
          data-testid={`${idPrefix}-new-name`}
        />
      </FieldRow>
      <FieldRow label="Type">
        <Select
          value={kind}
          onChange={(e) => setKind(e.target.value as 'sheet' | 'csv' | 'json')}
          className="h-8 text-xs"
        >
          <option value="sheet">Google Sheet (CSV)</option>
          <option value="csv">CSV URL</option>
          <option value="json">JSON URL</option>
        </Select>
      </FieldRow>
      <FieldRow label="URL">
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://api.example.com/data.json"
          className="h-8 font-mono text-xs"
          data-testid={`${idPrefix}-new-url`}
        />
      </FieldRow>
      <FieldRow label="Auth">
        <Select
          value={authType}
          onChange={(e) =>
            setAuthType(e.target.value as 'none' | 'bearer' | 'header')
          }
          className="h-8 text-xs"
          data-testid={`${idPrefix}-new-auth`}
        >
          <option value="none">None (public)</option>
          <option value="bearer">Bearer token</option>
          <option value="header">Custom header</option>
        </Select>
      </FieldRow>
      {authType === 'header' && (
        <FieldRow label="Header">
          <Input
            value={headerName}
            onChange={(e) => setHeaderName(e.target.value)}
            placeholder="X-Api-Key"
            className="h-8 font-mono text-xs"
          />
        </FieldRow>
      )}
      {authType !== 'none' && (
        <FieldRow label="Secret">
          <Input
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="token / key (write-only)"
            className="h-8 font-mono text-xs"
            data-testid={`${idPrefix}-new-secret`}
          />
        </FieldRow>
      )}
      <button
        type="button"
        disabled={busy || name.trim().length === 0 || url.trim().length === 0}
        onClick={() => void submit()}
        className="ml-[5rem] rounded bg-[color:var(--accent)] px-2 py-1 text-2xs font-medium text-[color:var(--accent-on)] disabled:opacity-50"
        data-testid={`${idPrefix}-new-submit`}
      >
        {busy ? 'Saving…' : 'Save source'}
      </button>
    </div>
  );
}
