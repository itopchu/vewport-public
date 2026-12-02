'use client';

import { useState } from 'react';
import {
  Heading1,
  Heading2,
  Type,
  Pilcrow,
  Image as ImageIcon,
  Video as VideoIcon,
  Square,
  Circle,
  Triangle,
  Minus,
  MoveUpRight,
  Star,
  PanelLeftClose,
} from 'lucide-react';
import { WIDGET_KINDS } from '@vewport/shared-types';
import { ElementPanelItem } from './ElementPanelItem';
import { WidgetTile } from './WidgetTile';
import { PluginTile } from './PluginTile';
import { WIDGET_CATALOG } from './widget-catalog';
import { useActiveWidgetPlugins } from '@/hooks/useWidgetPlugins';
import { cn } from '@/lib/utils';

interface ElementPanelProps {
  /** Called when the user clicks the fold-to-rail chevron. The shell
   *  owns the folded state — this is just a notification. */
  onFold?: () => void;
}

type Tab = 'text' | 'media' | 'shapes' | 'widgets' | 'plugins';

const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'text', label: 'Text' },
  { id: 'media', label: 'Media' },
  { id: 'shapes', label: 'Shapes' },
  { id: 'widgets', label: 'Widgets' },
  { id: 'plugins', label: 'Plugins' },
];

const ICON_CLASS = 'h-[1.375rem] w-[1.375rem]';

/**
 * The designer's element library. Mirrors the composition library exactly
 * — a tab strip over one scrollable grid — instead of the old stack of
 * collapsible accordions. The tabs hold the designer's own primitives
 * (text / media / shapes / widgets); the drag + click-to-add behaviour of
 * each tile is unchanged.
 */
export function ElementPanel({ onFold }: ElementPanelProps = {}): JSX.Element {
  const [tab, setTab] = useState<Tab>('text');
  // ADR 183 — org's installed ACTIVE widget plugins for the "Plugins" group.
  const { data: plugins } = useActiveWidgetPlugins();
  const activePlugins = plugins ?? [];

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-border bg-bg-secondary p-2">
        <div className="flex items-center justify-between px-1 pb-2">
          <h2 className="truncate text-xs font-semibold uppercase tracking-wide text-text-secondary">
            Elements
          </h2>
          {onFold && (
            <button
              type="button"
              onClick={onFold}
              aria-label="Fold elements panel"
              title="Fold elements panel"
              data-testid="designer-left-fold"
              className="-mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          )}
        </div>
        <div
          className="grid grid-cols-2 gap-1"
          role="tablist"
          aria-label="Elements"
        >
          {TABS.map((tb) => (
            <button
              key={tb.id}
              type="button"
              role="tab"
              aria-selected={tab === tb.id}
              onClick={() => setTab(tb.id)}
              data-testid={`element-tab-${tb.id}`}
              className={cn(
                'rounded px-2 py-1 text-xs font-medium transition-colors',
                tab === tb.id
                  ? 'bg-accent-primary text-[color:var(--accent-on)]'
                  : 'bg-bg-tertiary text-text-secondary hover:text-text-primary',
              )}
            >
              {tb.label}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-2">
        {tab === 'text' && (
          <div className="grid grid-cols-2 gap-2">
            <ElementPanelItem
              itemId="text.heading"
              label="Heading"
              icon={<Heading1 className={ICON_CLASS} />}
            />
            <ElementPanelItem
              itemId="text.subheading"
              label="Subheading"
              icon={<Heading2 className={ICON_CLASS} />}
            />
            <ElementPanelItem
              itemId="text.body"
              label="Body"
              icon={<Type className={ICON_CLASS} />}
            />
            <ElementPanelItem
              itemId="text.caption"
              label="Caption"
              icon={<Pilcrow className={ICON_CLASS} />}
            />
          </div>
        )}

        {tab === 'media' && (
          <div className="grid grid-cols-2 gap-2">
            <ElementPanelItem
              itemId="media.image"
              label="Image"
              icon={<ImageIcon className={ICON_CLASS} />}
            />
            <ElementPanelItem
              itemId="media.video"
              label="Video"
              icon={<VideoIcon className={ICON_CLASS} />}
            />
          </div>
        )}

        {tab === 'shapes' && (
          <div className="grid grid-cols-2 gap-2">
            <ElementPanelItem
              itemId="shape.rectangle"
              label="Rectangle"
              icon={<Square className={ICON_CLASS} />}
            />
            <ElementPanelItem
              itemId="shape.ellipse"
              label="Ellipse"
              icon={<Circle className={ICON_CLASS} />}
            />
            <ElementPanelItem
              itemId="shape.triangle"
              label="Triangle"
              icon={<Triangle className={ICON_CLASS} />}
            />
            <ElementPanelItem
              itemId="shape.line"
              label="Line"
              icon={<Minus className={ICON_CLASS} />}
            />
            <ElementPanelItem
              itemId="shape.arrow"
              label="Arrow"
              icon={<MoveUpRight className={ICON_CLASS} />}
            />
            <ElementPanelItem
              itemId="shape.star"
              label="Star"
              icon={<Star className={ICON_CLASS} />}
            />
          </div>
        )}

        {tab === 'widgets' && (
          <div className="grid grid-cols-2 gap-2">
            {WIDGET_KINDS.map((kind) => {
              const entry = WIDGET_CATALOG[kind];
              const { PaletteIcon } = entry;
              return (
                <WidgetTile
                  key={kind}
                  itemId={entry.itemId}
                  label={entry.paletteLabel}
                  icon={<PaletteIcon className={ICON_CLASS} />}
                  description={entry.description}
                  source={entry.source}
                />
              );
            })}
          </div>
        )}

        {tab === 'plugins' &&
          (activePlugins.length === 0 ? (
            <p
              className="px-2 py-6 text-center text-xs text-text-tertiary"
              data-testid="plugins-empty"
            >
              Install a widget plugin in Settings → Organization to place it
              here.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {activePlugins.map((plugin) => (
                <PluginTile key={plugin.id} plugin={plugin} />
              ))}
            </div>
          ))}
      </div>

      <p className="border-t border-border p-2 text-2xs text-text-tertiary">
        Drag onto the canvas, or click to add
      </p>
    </div>
  );
}
