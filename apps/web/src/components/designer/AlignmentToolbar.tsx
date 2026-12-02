'use client';

import type { DesignEngine } from '@vewport/design-engine';
import {
  AlignStartVertical,
  AlignCenterVertical,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignCenterHorizontal,
  AlignEndHorizontal,
  AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter,
} from 'lucide-react';
import { Button } from '@/components/shared/button';

interface AlignmentToolbarProps {
  engine: DesignEngine;
}

export function AlignmentToolbar({ engine }: AlignmentToolbarProps): JSX.Element {
  return (
    <div className="space-y-3 p-3">
      <div>
        <div className="mb-1 text-xs font-medium uppercase tracking-wide text-text-tertiary">
          Align
        </div>
        <div className="grid grid-cols-6 gap-1">
          <AlignButton
            label="Align left"
            icon={<AlignStartVertical className="h-4 w-4" />}
            onClick={() => engine.alignSelected('left')}
          />
          <AlignButton
            label="Center horizontally"
            icon={<AlignCenterVertical className="h-4 w-4" />}
            onClick={() => engine.alignSelected('center')}
          />
          <AlignButton
            label="Align right"
            icon={<AlignEndVertical className="h-4 w-4" />}
            onClick={() => engine.alignSelected('right')}
          />
          <AlignButton
            label="Align top"
            icon={<AlignStartHorizontal className="h-4 w-4" />}
            onClick={() => engine.alignSelected('top')}
          />
          <AlignButton
            label="Center vertically"
            icon={<AlignCenterHorizontal className="h-4 w-4" />}
            onClick={() => engine.alignSelected('middle')}
          />
          <AlignButton
            label="Align bottom"
            icon={<AlignEndHorizontal className="h-4 w-4" />}
            onClick={() => engine.alignSelected('bottom')}
          />
        </div>
      </div>
      <div>
        <div className="mb-1 text-xs font-medium uppercase tracking-wide text-text-tertiary">
          Distribute
        </div>
        <div className="grid grid-cols-6 gap-1">
          <AlignButton
            label="Distribute horizontally"
            icon={<AlignHorizontalDistributeCenter className="h-4 w-4" />}
            onClick={() => engine.distributeSelected('horizontal')}
          />
          <AlignButton
            label="Distribute vertically"
            icon={<AlignVerticalDistributeCenter className="h-4 w-4" />}
            onClick={() => engine.distributeSelected('vertical')}
          />
        </div>
      </div>
    </div>
  );
}

function AlignButton({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}): JSX.Element {
  return (
    <Button
      size="icon"
      variant="ghost"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="h-8 w-8"
    >
      {icon}
    </Button>
  );
}
