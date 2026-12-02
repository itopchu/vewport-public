import type { ChartWidgetConfig } from '@vewport/shared-types';
import {
  ensureHostLayout,
  setCleanup,
  shallowConfigKey,
  type WidgetCleanup,
} from './common';
import type { RenderOptions } from '../../types';
import { fetchDataSource, dataSourceToGrid } from './data-source';
import { parseCsv } from './table';

/**
 * P1c — Chart widget renderer. Draws a bar / line / pie chart as
 * dependency-free inline SVG so the designer and the player produce a pixel-
 * identical result (renderer-parity invariant — no chart library, no canvas).
 *
 * Two data modes, mirroring the table widget:
 *   - Live: `config.dataSource` set ⇒ fetch the normalized grid from the
 *     SSRF-guarded widget data proxy on `refreshMs` cadence.
 *   - Static: no data source ⇒ chart the inline `csv` fallback synchronously.
 *
 * `labelColumn` / `valueColumn` select the category + numeric series columns.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
// Fixed internal coordinate system; the SVG scales to the host via viewBox +
// preserveAspectRatio. Deterministic in jsdom (where getBoundingClientRect is 0).
const VIEW_W = 480;
const VIEW_H = 270;
const DEFAULT_COLOR = '#6366f1';
const AXIS_COLOR = '#3f3f46';
const TEXT_COLOR = '#e4e4e7';
const MUTED_COLOR = '#a1a1aa';
const STORED_KEY = 'widgetChartKey';

interface Series {
  labels: string[];
  values: number[];
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

/** Parse a possibly-formatted numeric cell ("$1,234.5", "42%") into a number. */
function toNumber(raw: string): number {
  const cleaned = raw.replace(/[^0-9.+\-eE]/g, '');
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : Number.NaN;
}

function extractSeries(
  grid: string[][],
  hasHeader: boolean,
  labelCol: number,
  valueCol: number,
): Series {
  const body = hasHeader ? grid.slice(1) : grid;
  const labels: string[] = [];
  const values: number[] = [];
  for (const row of body) {
    const value = toNumber(row[valueCol] ?? '');
    if (!Number.isFinite(value)) continue;
    labels.push((row[labelCol] ?? '').trim());
    values.push(value);
  }
  return { labels, values };
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function formatValue(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(Math.abs(value) < 10 ? 1 : 0);
}

/** A perceptually-spread palette for pie slices, anchored on the base colour. */
function sliceColor(index: number, base: string): string {
  if (index === 0) return base;
  const hue = (index * 47) % 360;
  return `hsl(${hue}, 62%, 58%)`;
}

function emptyState(message: string): SVGSVGElement {
  const svg = svgEl('svg', {
    viewBox: `0 0 ${VIEW_W} ${VIEW_H}`,
    width: '100%',
    height: '100%',
    preserveAspectRatio: 'xMidYMid meet',
  });
  const text = svgEl('text', {
    x: VIEW_W / 2,
    y: VIEW_H / 2,
    fill: MUTED_COLOR,
    'font-size': 16,
    'text-anchor': 'middle',
    'dominant-baseline': 'middle',
  });
  text.textContent = message;
  svg.appendChild(text);
  return svg;
}

function drawBar(
  svg: SVGSVGElement,
  series: Series,
  plot: { x: number; y: number; w: number; h: number },
  color: string,
  showValues: boolean,
): void {
  const max = Math.max(...series.values, 0) || 1;
  const baseline = plot.y + plot.h;
  const n = series.values.length;
  const slot = plot.w / n;
  const barW = Math.max(2, slot * 0.66);
  // Baseline axis.
  svg.appendChild(
    svgEl('line', {
      x1: plot.x,
      y1: baseline,
      x2: plot.x + plot.w,
      y2: baseline,
      stroke: AXIS_COLOR,
      'stroke-width': 1,
    }),
  );
  series.values.forEach((value, i) => {
    const ratio = Math.max(0, value) / max;
    const barH = plot.h * ratio;
    const x = plot.x + slot * i + (slot - barW) / 2;
    const y = baseline - barH;
    svg.appendChild(
      svgEl('rect', {
        x,
        y,
        width: barW,
        height: barH,
        rx: 2,
        fill: color,
      }),
    );
    if (showValues) {
      const label = svgEl('text', {
        x: x + barW / 2,
        y: y - 4,
        fill: TEXT_COLOR,
        'font-size': 11,
        'text-anchor': 'middle',
      });
      label.textContent = formatValue(value);
      svg.appendChild(label);
    }
    const cat = svgEl('text', {
      x: x + barW / 2,
      y: baseline + 14,
      fill: MUTED_COLOR,
      'font-size': 11,
      'text-anchor': 'middle',
    });
    cat.textContent = truncate(series.labels[i] ?? '', 8);
    svg.appendChild(cat);
  });
}

function drawLine(
  svg: SVGSVGElement,
  series: Series,
  plot: { x: number; y: number; w: number; h: number },
  color: string,
  showValues: boolean,
): void {
  const max = Math.max(...series.values, 0) || 1;
  const min = Math.min(...series.values, 0);
  const span = max - min || 1;
  const baseline = plot.y + plot.h;
  const n = series.values.length;
  svg.appendChild(
    svgEl('line', {
      x1: plot.x,
      y1: baseline,
      x2: plot.x + plot.w,
      y2: baseline,
      stroke: AXIS_COLOR,
      'stroke-width': 1,
    }),
  );
  const xOf = (i: number): number =>
    n === 1 ? plot.x + plot.w / 2 : plot.x + (plot.w * i) / (n - 1);
  const yOf = (v: number): number => baseline - (plot.h * (v - min)) / span;
  const points = series.values.map((v, i) => `${xOf(i)},${yOf(v)}`).join(' ');
  svg.appendChild(
    svgEl('polyline', {
      points,
      fill: 'none',
      stroke: color,
      'stroke-width': 2.5,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    }),
  );
  series.values.forEach((value, i) => {
    const cx = xOf(i);
    const cy = yOf(value);
    svg.appendChild(svgEl('circle', { cx, cy, r: 3.5, fill: color }));
    if (showValues) {
      const label = svgEl('text', {
        x: cx,
        y: cy - 8,
        fill: TEXT_COLOR,
        'font-size': 11,
        'text-anchor': 'middle',
      });
      label.textContent = formatValue(value);
      svg.appendChild(label);
    }
    const cat = svgEl('text', {
      x: cx,
      y: baseline + 14,
      fill: MUTED_COLOR,
      'font-size': 11,
      'text-anchor': 'middle',
    });
    cat.textContent = truncate(series.labels[i] ?? '', 8);
    svg.appendChild(cat);
  });
}

function drawPie(
  svg: SVGSVGElement,
  series: Series,
  plot: { x: number; y: number; w: number; h: number },
  base: string,
  showValues: boolean,
): void {
  const total = series.values.reduce((sum, v) => sum + Math.max(0, v), 0);
  if (total <= 0) {
    svg.appendChild(emptyStateText('No positive values to chart'));
    return;
  }
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h / 2;
  const radius = (Math.min(plot.w, plot.h) / 2) * 0.92;
  let angle = -Math.PI / 2; // start at 12 o'clock
  series.values.forEach((value, i) => {
    const frac = Math.max(0, value) / total;
    const next = angle + frac * Math.PI * 2;
    const x1 = cx + radius * Math.cos(angle);
    const y1 = cy + radius * Math.sin(angle);
    const x2 = cx + radius * Math.cos(next);
    const y2 = cy + radius * Math.sin(next);
    const largeArc = frac > 0.5 ? 1 : 0;
    const path = svgEl('path', {
      d: `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`,
      fill: sliceColor(i, base),
      stroke: '#18181b',
      'stroke-width': 1,
    });
    svg.appendChild(path);
    if (showValues && frac > 0.04) {
      const mid = (angle + next) / 2;
      const lx = cx + radius * 0.6 * Math.cos(mid);
      const ly = cy + radius * 0.6 * Math.sin(mid);
      const label = svgEl('text', {
        x: lx,
        y: ly,
        fill: '#ffffff',
        'font-size': 11,
        'text-anchor': 'middle',
        'dominant-baseline': 'middle',
      });
      label.textContent = `${Math.round(frac * 100)}%`;
      svg.appendChild(label);
    }
    angle = next;
  });
}

function emptyStateText(message: string): SVGTextElement {
  const text = svgEl('text', {
    x: VIEW_W / 2,
    y: VIEW_H / 2,
    fill: MUTED_COLOR,
    'font-size': 16,
    'text-anchor': 'middle',
    'dominant-baseline': 'middle',
  });
  text.textContent = message;
  return text;
}

/** Render the SVG chart into `host` from a resolved grid. */
function renderChart(
  host: HTMLElement,
  config: ChartWidgetConfig,
  grid: string[][],
  hasHeader: boolean,
): void {
  const labelCol = config.labelColumn ?? 0;
  const valueCol = config.valueColumn ?? 1;
  const series = extractSeries(grid, hasHeader, labelCol, valueCol);

  if (series.values.length === 0) {
    host.replaceChildren(emptyState('No chartable data'));
    return;
  }

  const svg = svgEl('svg', {
    viewBox: `0 0 ${VIEW_W} ${VIEW_H}`,
    width: '100%',
    height: '100%',
    preserveAspectRatio: 'xMidYMid meet',
  });
  svg.dataset.rendererType = 'widget-chart';
  svg.dataset.chartType = config.chartType;

  const hasTitle = Boolean(config.title && config.title.trim().length > 0);
  const topMargin = hasTitle ? 30 : 12;
  if (hasTitle) {
    const title = svgEl('text', {
      x: VIEW_W / 2,
      y: 18,
      fill: TEXT_COLOR,
      'font-size': 15,
      'font-weight': 600,
      'text-anchor': 'middle',
    });
    title.textContent = truncate(config.title!.trim(), 48);
    svg.appendChild(title);
  }

  const plot = {
    x: 30,
    y: topMargin,
    w: VIEW_W - 30 - 12,
    h: VIEW_H - topMargin - 24,
  };

  const color = config.color ?? DEFAULT_COLOR;
  const showValues = config.showValues ?? true;
  if (config.chartType === 'pie') {
    drawPie(svg, series, plot, color, showValues);
  } else if (config.chartType === 'line') {
    drawLine(svg, series, plot, color, showValues);
  } else {
    drawBar(svg, series, plot, color, showValues);
  }

  host.replaceChildren(svg);
}

export function applyChartWidget(
  el: HTMLElement,
  config: ChartWidgetConfig,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
): void {
  ensureHostLayout(el);
  el.style.alignItems = 'stretch';
  el.style.justifyContent = 'stretch';
  el.style.padding = '8px';
  el.style.overflow = 'hidden';

  const nextKey = shallowConfigKey(config);
  if (el.dataset[STORED_KEY] === nextKey && el.firstChild) {
    // Config unchanged and already drawn — keep the live timer running.
    return;
  }
  el.dataset[STORED_KEY] = nextKey;

  // Static mode — chart the inline CSV fallback synchronously.
  if (!config.dataSource) {
    const grid = parseCsv(config.csv ?? '');
    renderChart(el, config, grid, config.hasHeader ?? true);
    // No timers, but clear any prior live cleanup from a previous config.
    const prior = cleanups.get(el);
    if (prior) {
      try {
        prior();
      } catch {
        // ignore
      }
      cleanups.delete(el);
    }
    return;
  }

  // Live mode — fetch the grid from the data-source proxy on a cadence.
  const dataSource = config.dataSource;
  const placeholder = emptyState('Loading data…');
  el.replaceChildren(placeholder);

  const auth = opts.getAuthHeaders?.();
  if (!auth || Object.keys(auth).length === 0) {
    el.replaceChildren(emptyState('Sign in required'));
    return;
  }

  let aborted = false;
  const controller = new AbortController();
  const fetchOnce = async (): Promise<void> => {
    try {
      const data = await fetchDataSource(opts, dataSource, controller.signal);
      if (aborted) return;
      const { grid, hasHeader } = dataSourceToGrid(data);
      renderChart(el, config, grid, hasHeader);
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      if (aborted) return;
      // Keep the last good render if there is one; only show an error when empty.
      if (el.querySelector('[data-renderer-type="widget-chart"]') == null) {
        el.replaceChildren(emptyState('Data unavailable'));
      }
    }
  };

  void fetchOnce();
  const refreshMs = Math.max(15_000, config.refreshMs ?? 300_000);
  const handle = window.setInterval(() => {
    void fetchOnce();
  }, refreshMs);

  setCleanup(cleanups, el, () => {
    aborted = true;
    controller.abort();
    window.clearInterval(handle);
  });
}
