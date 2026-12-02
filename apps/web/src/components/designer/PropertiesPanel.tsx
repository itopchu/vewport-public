'use client';

import { MousePointer2 } from 'lucide-react';
import { useDesignerStore } from '@/stores/designerStore';
import { useDesignEngine } from './DesignerEngineContext';
import { PropertiesForm } from './PropertiesForm';
import { AlignmentToolbar } from './AlignmentToolbar';
import { readEngineId } from './element-data';

export function PropertiesPanel(): JSX.Element {
  const engine = useDesignEngine();
  const selectedIds = useDesignerStore((s) => s.selectedIds);
  // Subscribe to canvasVersion so field values re-read after every mutation.
  useDesignerStore((s) => s.canvasVersion);

  if (!engine) {
    return <EmptyState message="Loading designer engine…" />;
  }

  if (selectedIds.length === 0) {
    return (
      <EmptyState message="Select an element on the canvas to edit its properties." />
    );
  }

  if (selectedIds.length >= 2) {
    return <AlignmentToolbar engine={engine} />;
  }

  const id = selectedIds[0]!;
  const fabricObject = engine.getElement(id);
  if (!fabricObject) {
    return <EmptyState message="Selected element not found." />;
  }
  const verifiedId = readEngineId(fabricObject) ?? id;
  // Single selection — show the common alignment row first (left/center
  // /right + top/middle/bottom against the canvas), then the
  // element-specific properties form. Operators expect to see alignment
  // anywhere they see one of "their" elements selected; gating it
  // behind multi-select hid it from the most common case.
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-border/60">
        <AlignmentToolbar engine={engine} />
      </div>
      <div className="flex-1 overflow-y-auto">
        <PropertiesForm engine={engine} id={verifiedId} fabricObject={fabricObject} />
      </div>
    </div>
  );
}

function EmptyState({ message }: { message: string }): JSX.Element {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-text-tertiary">
      <MousePointer2 className="h-6 w-6" />
      <p className="text-xs">{message}</p>
    </div>
  );
}
