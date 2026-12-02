'use client';

import * as Tooltip from '@radix-ui/react-tooltip';
import { ElementPanelItem } from './ElementPanelItem';
import type { ElementPanelItemId } from './designer-utils';
import { cn } from '@/lib/utils';

interface WidgetTileProps {
  itemId: ElementPanelItemId;
  label: string;
  icon: React.ReactNode;
  /** One-line description of what the widget shows + the data source
   *  it pulls from. Surfaces in the hover-card so an operator can see
   *  what to expect BEFORE dragging the widget onto the canvas. */
  description: string;
  /** Optional secondary line (data sources, refresh cadence, etc). */
  source?: string;
  /** Mark the tile as a forthcoming feature. The widget still inserts
   *  (the renderer ships a sensible placeholder) but the label gets a
   *  `(soon)` suffix and the hover-card explains the gap. */
  soon?: boolean;
}

/**
 * Widget panel tile. Wraps `ElementPanelItem` in a hover-card so the
 * operator sees a 2–4 line explainer (what data the widget renders,
 * where that data comes from, refresh cadence) before they drop it on
 * the canvas. Replaces the prior bare "Coming soon" affordance which
 * gave users zero context for picking the right widget.
 */
export function WidgetTile({
  itemId,
  label,
  icon,
  description,
  source,
  soon,
}: WidgetTileProps): JSX.Element {
  const visibleLabel = soon ? `${label} (soon)` : label;

  return (
    <Tooltip.Provider delayDuration={250}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <div className="relative">
            <ElementPanelItem
              itemId={itemId}
              label={visibleLabel}
              icon={icon}
              description={description}
            />
            {soon && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-1 top-1 rounded-sm bg-[color:var(--accent)]/15 px-1 py-px text-3xs font-medium uppercase tracking-wide text-[color:var(--accent)]"
              >
                soon
              </span>
            )}
          </div>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side="right"
            sideOffset={8}
            collisionPadding={8}
            className={cn(
              'z-tooltip max-w-[16rem] rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-1)]',
              'px-3 py-2 text-xs leading-relaxed text-[color:var(--text-2)] shadow-lg',
              'data-[state=delayed-open]:animate-in data-[state=closed]:animate-out',
              'data-[state=closed]:fade-out-0 data-[state=delayed-open]:fade-in-0',
            )}
          >
            <div className="text-2xs font-semibold uppercase tracking-wide text-[color:var(--text-1)]">
              {label}
              {soon && (
                <span className="ml-1 text-[color:var(--accent)]">
                  · coming soon
                </span>
              )}
            </div>
            <p className="mt-1 text-[color:var(--text-2)]">{description}</p>
            {source && (
              <p className="mt-1 text-3xs uppercase tracking-wide text-[color:var(--text-3)]">
                {source}
              </p>
            )}
            <Tooltip.Arrow className="fill-[color:var(--border-1)]" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
