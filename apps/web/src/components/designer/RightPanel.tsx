'use client';

import { PanelRightClose } from 'lucide-react';
import { useDesignerStore } from '@/stores/designerStore';
import { PropertiesPanel } from './PropertiesPanel';
import { LayersPanel } from './LayersPanel';
import { AnimationPanel } from './AnimationPanel';
import { VersionHistoryPanel } from './VersionHistoryPanel';
import { cn } from '@/lib/utils';

const TABS = [
  { id: 'properties', label: 'Element' },
  { id: 'layers', label: 'Layers' },
  { id: 'animation', label: 'Animation' },
  { id: 'history', label: 'History' },
] as const;

interface RightPanelProps {
  /** Called when the user clicks the fold-to-rail chevron. */
  onFold?: () => void;
}

export function RightPanel({ onFold }: RightPanelProps = {}): JSX.Element {
  const tab = useDesignerStore((s) => s.rightPanelTab);
  const setTab = useDesignerStore((s) => s.setRightPanelTab);

  return (
    <div className="flex h-full flex-col">
      <h2 className="truncate border-b border-border bg-bg-secondary px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-text-secondary">
        Properties
      </h2>
      <div className="flex min-w-0 items-stretch border-b border-border bg-bg-secondary">
        <div role="tablist" className="flex min-w-0 flex-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              data-testid={`right-panel-tab-${t.id}`}
              onClick={() => setTab(t.id)}
              className={cn(
                'min-w-0 flex-1 truncate border-b-2 px-1.5 py-2 text-2xs font-medium uppercase tracking-tight transition-colors',
                tab === t.id
                  ? 'border-accent-primary text-text-primary'
                  : 'border-transparent text-text-tertiary hover:text-text-secondary',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        {onFold && (
          <button
            type="button"
            onClick={onFold}
            aria-label="Fold properties panel"
            title="Fold properties panel"
            data-testid="designer-right-fold"
            className="flex w-8 flex-shrink-0 items-center justify-center border-l border-border text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto">
        {tab === 'properties' && <PropertiesPanel />}
        {tab === 'layers' && <LayersPanel />}
        {tab === 'animation' && <AnimationPanel />}
        {tab === 'history' && <VersionHistoryPanel />}
      </div>
    </div>
  );
}
