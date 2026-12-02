'use client';

import { useEffect, useState } from 'react';
import type { DesignEngine } from '@vewport/design-engine';
import type { HtmlWidgetConfig } from '@vewport/shared-types';
import { FieldRow, PropertySection } from './PropertySection';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';
import { cn } from '@/lib/utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

type Mode = 'url' | 'html';

// Matches a single <iframe src="..."> tag (no surrounding markup) so we can
// round-trip URL mode safely. The opening tag may carry other attributes;
// we only extract the src and trust the rest.
const IFRAME_SRC_RE = /^\s*<iframe\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/iframe>\s*$/i;

function detectModeAndUrl(html: string): { mode: Mode; url: string } {
  const match = IFRAME_SRC_RE.exec(html);
  if (match && match[1]) return { mode: 'url', url: match[1] };
  return { mode: 'html', url: '' };
}

function buildIframeHtml(rawUrl: string): string {
  const url = rawUrl.trim();
  if (!url) return '';
  // Only allow http(s):// and protocol-relative URLs to keep the iframe safe.
  // The widget renderer also enforces sandbox; this is a UI-side guard.
  const safe = /^(https?:\/\/|\/\/)/i.test(url) ? url : `https://${url}`;
  const escaped = safe.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<iframe src="${escaped}" style="width:100%;height:100%;border:0" allowfullscreen></iframe>`;
}

export function HtmlPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<HtmlWidgetConfig>(fabricObject);
  const update = (patch: Partial<HtmlWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  const detected = detectModeAndUrl(config.html ?? '');
  const [mode, setMode] = useState<Mode>(detected.mode);
  const [urlDraft, setUrlDraft] = useState(detected.url);

  // Re-sync URL draft when the user selects a different element (id changes)
  // or when the underlying html flips between iframe-only and arbitrary HTML
  // (e.g. an undo). We deliberately do NOT sync on every config.html change
  // so typing in URL mode doesn't ping-pong.
  useEffect(() => {
    const next = detectModeAndUrl(config.html ?? '');
    setMode(next.mode);
    setUrlDraft(next.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const handleUrlChange = (value: string): void => {
    setUrlDraft(value);
    update({ html: buildIframeHtml(value) });
  };

  return (
    <PropertySection title="HTML" persistKey="html">
      <div className="flex gap-1 rounded-md border border-border bg-bg-tertiary p-0.5 text-xs">
        <button
          type="button"
          onClick={() => setMode('url')}
          data-testid="html-mode-url"
          aria-pressed={mode === 'url'}
          className={cn(
            'flex-1 rounded px-2 py-1 transition-colors',
            mode === 'url'
              ? 'bg-bg-primary text-text-primary shadow-sm'
              : 'text-text-secondary hover:text-text-primary',
          )}
        >
          URL
        </button>
        <button
          type="button"
          onClick={() => setMode('html')}
          data-testid="html-mode-html"
          aria-pressed={mode === 'html'}
          className={cn(
            'flex-1 rounded px-2 py-1 transition-colors',
            mode === 'html'
              ? 'bg-bg-primary text-text-primary shadow-sm'
              : 'text-text-secondary hover:text-text-primary',
          )}
        >
          HTML
        </button>
      </div>

      {mode === 'url' ? (
        <FieldRow label="URL">
          <input
            type="url"
            value={urlDraft}
            onChange={(e) => handleUrlChange(e.target.value)}
            placeholder="https://example.com"
            data-testid="html-url-input"
            className="w-full rounded-md border border-border bg-bg-secondary px-2 py-1.5 text-xs text-text-primary focus:border-accent-primary focus:outline-none"
          />
        </FieldRow>
      ) : (
        <FieldRow label="HTML">
          <textarea
            value={config.html ?? ''}
            onChange={(e) => update({ html: e.target.value })}
            placeholder="<h1>Hello</h1>"
            rows={6}
            data-testid="html-source"
            className="w-full resize-y rounded-md border border-border bg-bg-secondary p-2 font-mono text-xs text-text-primary focus:border-accent-primary focus:outline-none"
          />
        </FieldRow>
      )}

      <FieldRow label="Scripts">
        <input
          type="checkbox"
          checked={Boolean(config.allowScripts)}
          onChange={(e) => update({ allowScripts: e.target.checked })}
          data-testid="html-allow-scripts"
          className="h-4 w-4"
        />
      </FieldRow>
    </PropertySection>
  );
}
